use integer_encoding::VarInt;

// LevelDB's on-disk log format has 32 KiB blocks and 7-byte fragment headers.
const BLOCK_SIZE: usize = 32 * 1024;
const HEADER_SIZE: usize = 7;
const MASK_DELTA: u32 = 0xa282_ead8;
const MAX_SEQUENCE: u64 = (1 << 56) - 1;

pub(super) fn validate_wal(bytes: &[u8]) -> Option<()> {
    validate_log(bytes, validate_batch)
}

pub(super) fn validate_manifest(bytes: &[u8]) -> Option<()> {
    // The manifest holds version edits. rusty-leveldb decodes their payloads.
    (!bytes.is_empty()).then_some(())?;
    validate_log(bytes, |record| (!record.is_empty()).then_some(()))
}

fn validate_log(bytes: &[u8], validate_record: impl Fn(&[u8]) -> Option<()>) -> Option<()> {
    let mut partial: Option<Vec<u8>> = None;
    for block in bytes.chunks(BLOCK_SIZE) {
        let mut rest = block;
        while let Some((header, payload)) = rest.split_first_chunk::<HEADER_SIZE>() {
            let &[a, b, c, d, lo, hi, kind] = header;
            let length = usize::from(u16::from_le_bytes([lo, hi]));
            let fragment = payload.get(..length)?;
            let checksum = crc32c::crc32c(&rest[6..HEADER_SIZE + length]);
            if checksum.rotate_right(15).wrapping_add(MASK_DELTA)
                != u32::from_le_bytes([a, b, c, d])
            {
                return None;
            }
            rest = &payload[length..];
            match (kind, partial.as_mut()) {
                (1, None) => validate_record(fragment)?,
                (2, None) if rest.is_empty() => partial = Some(fragment.to_vec()),
                (3, Some(record)) if rest.is_empty() => record.extend_from_slice(fragment),
                (4, Some(record)) => {
                    record.extend_from_slice(fragment);
                    validate_record(record)?;
                    partial = None;
                }
                _ => return None,
            }
        }
        if !rest.is_empty() && (block.len() != BLOCK_SIZE || rest.iter().any(|byte| *byte != 0)) {
            return None;
        }
    }
    partial.is_none().then_some(())
}

fn validate_batch(batch: &[u8]) -> Option<()> {
    let (sequence, batch) = batch.split_first_chunk::<8>()?;
    let (count, mut entries) = batch.split_first_chunk::<4>()?;
    let count = u32::from_le_bytes(*count);
    let last_sequence = u64::from_le_bytes(*sequence)
        .checked_add(u64::from(count))?
        .checked_sub(1)?;
    if last_sequence > MAX_SEQUENCE {
        return None;
    }
    for _ in 0..count {
        let (&tag, tail) = entries.split_first()?;
        let after_key = skip_length_prefixed(tail)?;
        entries = match tag {
            0 => after_key,
            1 => skip_length_prefixed(after_key)?,
            _ => return None,
        };
    }
    entries.is_empty().then_some(())
}

fn skip_length_prefixed(bytes: &[u8]) -> Option<&[u8]> {
    let (length, prefix) = u64::decode_var(bytes)?;
    let length = u32::try_from(length).ok()? as usize;
    if prefix > 5 {
        return None;
    }
    bytes.get(prefix..)?.get(length..)
}

#[cfg(test)]
mod tests {
    use rusty_leveldb::WriteBatch;

    use super::*;

    fn fragment(log: &mut Vec<u8>, kind: u8, batch: &[u8]) {
        let start = log.len();
        log.extend_from_slice(&[0; 4]);
        log.extend_from_slice(&u16::try_from(batch.len()).unwrap().to_le_bytes());
        log.push(kind);
        log.extend_from_slice(batch);
        let checksum = crc32c::crc32c(&log[start + 6..]);
        log[start..start + 4].copy_from_slice(
            &checksum
                .rotate_right(15)
                .wrapping_add(MASK_DELTA)
                .to_le_bytes(),
        );
    }

    #[test]
    fn damaged_later_record_rejects_the_whole_log() {
        let mut write = WriteBatch::default();
        write.put(b"key", b"value");
        let mut delete = WriteBatch::default();
        delete.delete(b"key");
        let mut log = Vec::new();
        fragment(&mut log, 1, &write.encode(1));
        fragment(&mut log, 1, &delete.encode(2));
        assert!(validate_wal(&log).is_some());

        *log.last_mut().unwrap() ^= 1;
        assert!(validate_wal(&log).is_none());
    }

    #[test]
    fn fragmented_records_must_reach_the_final_fragment() {
        let mut write = WriteBatch::default();
        write.put(b"key", &vec![b'x'; BLOCK_SIZE]);
        let batch = write.encode(1);
        let (first, last) = batch.split_at(BLOCK_SIZE - HEADER_SIZE);
        let mut log = Vec::new();
        fragment(&mut log, 2, first);
        assert!(validate_wal(&log).is_none());

        fragment(&mut log, 4, last);
        assert!(validate_wal(&log).is_some());
    }

    #[test]
    fn manifest_checks_framing_without_treating_version_edits_as_write_batches() {
        let mut manifest = Vec::new();
        fragment(&mut manifest, 1, &[2, 7]);
        assert!(validate_manifest(&manifest).is_some());
        *manifest.last_mut().unwrap() ^= 1;
        assert!(validate_manifest(&manifest).is_none());
    }
}

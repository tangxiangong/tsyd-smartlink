# Profile 3 injection-pump history

Injection history is a physical storage-order stream. No date index, sorting,
startup scan, or background history scan is required. Record indices increase
from the first Flash record through the unflushed RAM records. Flushing RAM does
not change these indices. RTC changes do not affect the order.

## Counts and stream descriptor

`LOG_STORAGE` keeps its 13-byte envelope. `totalRecords` is the persisted Flash
count plus the RAM-buffer count, capped at 40000. Capacity is
`40000 * sizeof(RECORD)` and slot size is `sizeof(RECORD)` (currently 52 bytes).
There is no module-count metadata or per-record integrity checksum.

Profile 3 uses `LOG_DAY_REQUEST(0)` as its single stream descriptor, without
reading any record. Its response has stream key `0`, `recordCount=totalRecords`,
and one valid entry when nonempty. Any other descriptor index is invalid.
The legacy `totalDays` field in both responses is the **stream-entry count**
(0 when empty, otherwise 1), not the number of calendar dates.

## Direct records

`STORED_LOG_REQUEST` remains two little-endian u32 values: stream key `0`, then
absolute physical record index. Out-of-range indices and nonzero stream keys
are rejected. The response is **16 bytes for Profile 3**:

| Offset | Size | Value |
| --- | --- | --- |
| 0 | 4 | Local seconds since midnight |
| 4 | 1 | Level |
| 5 | 1 | Channel 1–3 or system 4 |
| 6 | 2 | Event code |
| 8 | 2 | Trigger |
| 10 | 2 | Mode |
| 12 | 4 | Record date, YYYYMMDD; 0 means invalid/missing RTC date |

Profiles 1 and 2 retain their existing 12-byte record format and date paging.
The updated Profile 3 firmware and clients must be deployed together; old
12-byte Profile 3 records are rejected rather than assigned an invented date.

Clients snapshot the total count when starting a query/export, request indices
0 through snapshotCount-1, and preserve that order in lists and exports. New
records appear on refresh. Pagination and resumable export keep the absolute
record offset; they must not sort dates or reverse the physical indices.

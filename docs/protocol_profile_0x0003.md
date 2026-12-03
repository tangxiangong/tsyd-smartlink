# Profile 3 injection-pump history

Injection history is a physical storage-order stream. No date index, date sorting,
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
are rejected. The response is **32 bytes for Profile 3**:

| Offset | Size | Value |
| --- | --- | --- |
| 0 | 4 | Local seconds since midnight; 0xFFFFFFFF means invalid/missing RTC time |
| 4 | 1 | Level |
| 5 | 1 | Channel 1–3 or system 4 |
| 6 | 2 | Event code |
| 8 | 2 | Trigger |
| 10 | 2 | Mode |
| 12 | 4 | Record date, YYYYMMDD; 0 means invalid/missing RTC date |
| 16 | 4 | Rate, 0.01 mL/h |
| 20 | 4 | VTBD (待入量), 0.01 mL |
| 24 | 4 | Infused total (已入量), 0.01 mL |
| 28 | 4 | Dose, 0.01 of the dose unit |

The remaining record detail page fields do not fit the 32-byte frame payload
limit. `STORED_LOG_DETAIL_REQUEST` (`0x3A`) takes the same 8-byte request as
`STORED_LOG_REQUEST` and returns `STORED_LOG_DETAIL` (`0x3B`), 32 bytes:

| Offset | Size | Value |
| --- | --- | --- |
| 0 | 1 | Syringe size index: 1, 2, 5, 10, 20, 30, 50 mL; 7 and 8 undefined |
| 1 | 1 | Pressure level 0–20, shown as `50 + level * 5` kPa |
| 2 | 1 | Dose unit index (`cst_cDoseUnit_List`, 0–54) |
| 3 | 1 | Program stage, zero based |
| 4 | 1 | Program stage count |
| 5 | 1 | Brand length, 0–26 |
| 6 | 26 | Brand as UTF-8 converted from the stored GBK name, zero padded |

Both responses apply the same index, stream-key and record validation; the
opcode is only accepted by Profile 3. Invalid brand bytes yield an empty brand,
not a rejected record. Dose and dose unit are written only in drug/weight mode
and stages only in program mode, so clients show them only for those modes.
`drugConc`, `drugUnit` and `presLevel1` are never written and are not sent.
The history list reads both responses for each displayed record.

Wireless export uses the [common batch protocol](desktop/smartlink-device-protocol.md#无线历史导出).
OPEN captures the number of physical records including buffered RAM entries. SNAP_DAY
exposes that frozen count under stream key zero. Each exported record is exactly 65
bytes in the reassembled batch body: one length byte (`20` hex), the 32-byte base
payload, and the 32-byte detail payload. The pump reads each raw RECORD once and
uses it for both payloads. Frame boundaries are independent of record boundaries.
Appending records or flushing RAM to Flash preserves the frozen index order.

Event, trigger and mode text follows the pump's record pages (`UI_Record.c`,
`UI_Mode.c`), e.g. `开始输液；手动；体重模式；速度 12.34 mL/h；待入量 50.00 mL；
已入量 1.20 mL；剂量 0.99 mg/kg/min；压力等级 80 kPa；注射器 平安 50 mL`.

Profiles 1 and 2 use date paging and have 31-byte and 12-byte base records respectively.
Invalid RTC date/time fields do not invalidate the event. Clients display these
unknown fields as `--`, preserving valid dates or times independently. Other
event, channel, trigger and mode validation remains unchanged.
The updated Profile 3 firmware and clients must be deployed together; older
16-byte Profile 3 records are rejected.

Clients snapshot the total count when starting a query/export, request indices
snapshotCount-1 down through 0, matching the pump screen with newest physical
records first in lists and exports. New records appear on refresh. Pagination
and resumable export store the number of records scanned from the snapshot end;
the requested physical index is snapshotCount-1-offset. RTC rollback or missing
dates must not change this order. This applies to desktop serial, BLE and Wi-Fi,
and mini-program BLE and Wi-Fi. Older ascending-order export checkpoints cannot
resume under the new order; start a new export.

## Realtime alarms and battery display

Profile 3 reuses the 8-byte `LOG_EVENT` (`0x30`) and same-sequence `LOG_ACK`
(`0x31`). Module is 1; code is `0x0300 + zero_based_channel * 32 + alarm_id`.
Channels are 0–2; alarm IDs are 1–29 and 31 (0 and 30 are reserved). IDs 1–8
use WARN (1), IDs 9–29 and 31 use ERROR (2). Both argument fields are zero.
This realtime alarm catalog is distinct from the stored-operation catalog.

The wireless task observes each connected channel's alarm bitmap. Newly observed
alarms are sent immediately; active high-priority alarms repeat every 10 seconds,
low-priority alarms every 30 seconds. Clearing an alarm or disconnecting its
channel stops reminders. Local buzzer volume and mute do not affect this timing.
The SDK owns authenticated-session delivery, acknowledgment and retransmission.
Clients preserve events in session history and suppress transient notifications
when the same device/channel/code is already displayed as an active alarm.

The existing 11-byte STATUS still carries battery millivolts and charge state.
Both clients compute percentage using the same three-cell battery curve as
Profile 2 (`estimateInfusionBatteryPercent`). Zero, missing and `0xFFFF` voltages
remain unknown; charging does not override the voltage-based percentage.

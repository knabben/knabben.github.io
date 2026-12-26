+++
title = "Serializability and Isolation"
description = "Serializable schedules, two-phase locking and serializable snapshot isolation."
date = 2026-06-27

[taxonomies]
tags = ["databases", "transactions", "postgresql"]
series = ["Distributed engineering"]

[extra]
first_published = "https://www.linkedin.com/pulse/serializability-isolation-amim-knabben-lbvgf/"
+++

*This article first appeared [on LinkedIn](https://www.linkedin.com/pulse/serializability-isolation-amim-knabben-lbvgf/) on 27 June 2026.*

Running multiple transactions simultaneously increases throughput, improves system utilization, and reduces transaction wait times. However, executing transactions concurrently can jeopardize data consistency. As a result, systems must manage how concurrent transactions interact to maintain consistency.

A transaction, by itself, maintains consistency. Therefore, executing transactions one after another (serially) ensures the database remains consistent. A sequence of transaction executions is called a schedule; it records the essential actions (such as reads and writes) that influence concurrency while omitting the internal details of each transaction.

Any schedule resulting from concurrent processing of transactions must produce the same effect as if those transactions had been executed one after another, in a serial order. In other words, the outcome should be equivalent to a serial schedule. These are known as serializable schedules.

A system that enforces this property is said to provide **serializability**. Concurrency-control policies aim to maximize concurrency while ensuring that all generated schedules are serializable, recoverable, and cascadeless.

PostgreSQL's Serializable isolation at this case level offers the strongest of these guarantees. It makes concurrent transactions behave as though they had run one at a time in a strictly serial order. As with Repeatable Read, an application using Serializable must be prepared to retry any transaction that fails with a serialization error.

Mechanically, PostgreSQL builds Serializable on top of Repeatable Read: it runs the same snapshot isolation underneath and then adds a layer that monitors the read-write dependencies among live transactions. When that layer spots a cycle of conflicts that no serial ordering could have produced, it aborts one of the transactions involved rather than let the anomaly commit. The snapshot provides isolation; conflict tracking closes the gap between "looks isolated" and "actually serializable." There are a few serialization level implementations across different databases.

## Timestamp

One common approach to implementing isolation is to assign a timestamp to each transaction when it begins. For every data item, the system maintains two timestamps: the **read timestamp**, the largest timestamp of any transaction that has read the item, and the **write timestamp**, the largest timestamp of any transaction that has written it. CockroachDB, for example, uses an optimistic, multi-version, timestamp-ordered concurrency control system.

## Pessimistic Concurrency - Two-Phase Locking

For decades, 2PL has been the standard way to implement serializability, but many applications avoid it because of its cost to concurrency. Under 2PL, writers not only block other writers but also block readers, and readers block writers. This is exactly the property that snapshot isolation gives up to go faster: its guarantee that *"readers never block writers, and writers never block readers"* is, point for point, the inverse of how 2PL behaves. 2PL enforces serializability by managing a small set of lock types, granted only when compatible and (in its rigorous form) held until the transaction commits:

- **Shared (S) locks**: taken for reads. Multiple transactions can hold an S lock on the same row at once, since reads don't conflict with each other.
- **Exclusive (X) locks**: taken for inserts, updates, and deletes. An X lock is incompatible with both S and X requests, so while one transaction holds it, no other transaction can acquire a lock to read or write that row.
- **Range locks (e.g.** RangeS-S): taken under SERIALIZABLE to lock not just the rows that match a predicate but the *gaps* between them, preventing phantom rows from appearing in a range another transaction has already read. These are what the SERIALIZABLE write-skew demo above actually contends on: both SELECTs take a shared range lock over the status = 'on' rows, and the deadlock forms when each then tries to convert that range to a write lock that the other still holds shared.

Run the MSSQL container:

```bash
docker run -e "ACCEPT_EULA=Y" \
       -e "MSSQL_SA_PASSWORD=Cerebro@Forte5433" \
       -p 1433:1433 --name mssql-2pl -d \
       mcr.microsoft.com/mssql/server:2025-latest
```

The following example shows a shared range S lock. In the first t0 start a serializable transaction, and do the same in another session for t1:

```sql
-- [t0]
1> SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;
2> BEGIN TRAN;
3> SELECT COUNT(*) AS on_call_count FROM on_call WHERE status = 'on';
   -- growing phase: t0 takes RangeS locks over the 'on' key range, held to commit

-- [t1]
1> SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;
2> BEGIN TRAN;
3> SELECT COUNT(*) AS on_call_count FROM on_call WHERE status = 'on';
   -- NOW BOTH transactions hold a shared lock over the same range

-- [t0]  try to write
1> UPDATE on_call SET status = 'off' WHERE doctor = 'alice';
   -- wants an X lock inside a range t1 holds shared → t0 BLOCKS, waiting on t1

-- [t1]  try to write
1> UPDATE on_call SET status = 'off' WHERE doctor = 'bob';
   -- wants an X lock inside a range t0 holds shared, but t0 is already
   -- waiting on t1.
2> COMMIT TRAN;
   -- t1 survives: bob = 'off', alice still 'on'.

-- [t0]  the deadlock error
1> COMMIT TRAN;
Msg 1205, Level 13, State 51, Server 39972267cb2c, Line 5
Transaction (Process ID 53) was deadlocked on lock resources with another
process and has been chosen as the deadlock victim. Rerun the transaction.
   -- t0 was already rolled back when the cycle was detected (at t1's UPDATE).
```

## Optimistic Concurrency - Serializable Snapshot Isolation

Serializable snapshot isolation is an optimistic concurrency-control technique. "Optimistic" here means a transaction never blocks when it hits a potential conflict; it runs to completion on the bet that no real conflict will materialize. The check is deferred until commit: the database asks whether the transaction's execution was actually serializable, and if it wasn't, it aborts the transaction and forces a retry. Only executions equivalent to some serial order are permitted to commit.

Snapshot isolation is a multiversion protocol, meaning each transaction reads from a consistent version of the database fixed at its start and validates only its *writes* at commit, never taking read locks. That validation catches write-write conflicts but says nothing about reads, so SI permits some non-serializable schedules — write skew being the canonical one. It's fast and widely implemented precisely because it skips read-side checking, and broken for the same reason. **SSI is the extension** that closes the gap: it preserves *SI's lock-free reads* while adding detection of the read-write conflicts that SI ignores, thereby promoting snapshot isolation to true serializability.

While 2PL pays the cost of a conflict during the transaction (as waiting/deadlocks). SSI defers it to commit, paying as an **abort+retry**. The two protocols differ not in whether conflicts cost something, but in when that cost comes due: 2PL up front as blocking. ***When conflicts are rare***, SSI comes out ahead because it skips blocking on every transaction and pays the abort cost only on the few that actually conflict.

In PostgreSQL, these are the same engine with one feature toggled.

- REPEATABLE READ is plain SI: snapshot reads, write validation, no read tracking.
- SERIALIZABLE is SSI: the identical machinery plus the read-write conflict detection that makes it serializable. Both rest on MVCC and a snapshot taken at the transaction's first statement; the only difference is whether that extra detection layer is running.

```sql
BEGIN;
SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;
  -- ... statements ...
COMMIT;
```

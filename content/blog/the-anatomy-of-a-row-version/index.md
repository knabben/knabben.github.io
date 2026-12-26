+++
title = "The Anatomy of a Row Version"
description = "How PostgreSQL stores row versions, builds snapshots and cleans up with vacuum."
date = 2026-06-22

[taxonomies]
tags = ["databases", "transactions", "postgresql"]
series = ["Distributed engineering"]

[extra]
first_published = "https://www.linkedin.com/pulse/anatomy-row-version-amim-knabben-gp2mf/"
+++

*This article first appeared [on LinkedIn](https://www.linkedin.com/pulse/anatomy-row-version-amim-knabben-gp2mf/) on 22 June 2026.*

In the context of isolation, concurrency control refers to the collection of techniques used to manage interactions among transactions that execute simultaneously. The core challenge is enabling multiple transactions to run in parallel without interfering with each other or compromising data integrity. It can be divided into:

**Optimistic concurrency control (OCC)** allows transactions to read and write concurrently without blocking each other. Each transaction tracks its read and write sets, and before committing, the system checks whether the combined sequence of operations would violate serializability. If a conflict is detected at commit time, one of the conflicting transactions is rolled back to maintain consistency. *Let transactions proceed, validate at commit, and assume conflicts are rare.* Postgres's pure-OCC pattern is an application-managed version column; its **SERIALIZABLE** level uses SSI, an MVCC-based variant that tracks dependencies during execution and can abort even before commit.

**Pessimistic (also known as conservative) concurrency control (PCC)** can be either lock-based or nonlocking. Lock-based approaches require transactions to acquire and hold locks on database records, preventing other transactions from modifying or accessing those records until the locks are released. This ensures consistency but can introduce contention and blocking. Nonlocking methods, on the other hand, track lists of read and write operations for each transaction and restrict their execution based on the schedules and statuses of other in-progress transactions, thereby enforcing serial order without explicit locks. Unlike lock-based PCC, they cannot deadlock. *Prevent conflicts up front by blocking (locks, with 2PL as the protocol governing them) or by aborting out-of-order operations.*

**Multiversion concurrency control (MVCC)** stores multiple versions of each row rather than overwriting in place. This allows readers to access a consistent snapshot of the database without waiting for writers, while writers update data without blocking readers. By maintaining several versions, MVCC enables reads and writes to proceed concurrently. The resulting "snapshot" is the consistent view assembled from these versions.

MVCC can be implemented in several ways: using validation techniques (where only one of the updating or committing transactions is allowed to succeed), lockless methods such as timestamp ordering, or lock-based approaches like two-phase locking. These mechanisms provide flexibility in managing concurrent transactions. MVCC isn't strictly a sibling of OCC and PCC. It's a versioning scheme that combines with them. SSI is MVCC snapshots plus optimistic validation, and PostgreSQL pairs MVCC with explicit write locking.

One of the primary use cases for MVCC is to implement snapshot isolation, enabling transactions to access a consistent view of the data without interfering with each other. *Postgres always uses MVCC; its default isolation level is Read Committed, which takes a new snapshot for every statement.*

- **MVCC** = the *mechanism* (multiple versions + visibility rules).
- **Snapshot** = the *consistent view* that the mechanism produces for **a single** transaction.
- **Snapshot Isolation** = an *isolation level* (a guarantee) that you can *implement* using MVCC.

## Storage Primitives

The page (aka block) is the unit Postgres reads and writes to disk, with a default size of 8KB; the tuple is a single-row unit of data living inside the page. Each page has a certain structure: a header at the lowest address with a fixed size, and an array of item pointers, free space, items (row versions), and special space.

Tuples represent the fundamental units of stored data in the database, each encompassing not only the row's actual content but also metadata that enables MVCC. Instead of a single row, tables manage multiple versions of a row: whenever a row is updated or deleted, a new tuple version is created, allowing the database to maintain a history of changes. The tuple header contains essential metadata used for version tracking and visibility decisions, including:

- **t_xmin** (4 bytes) — txid of the transaction that *inserted* this version
- **t_xmax** (4 bytes) — txid that *deleted or superseded* it; 0 means still live
- **t_cid / t_xvac** (4 bytes, union) — command id within the inserting transaction (so a transaction can see its own earlier statements' effects)
- **t_ctid** (6 bytes) — an ItemPointer (block, offset); for a live tuple it points to itself, for a superseded one it points to the *next version in the chain*
- **t_infomask2** (2 bytes) — attribute count + flags (including the HOT-update bits)
- **t_infomask** (2 bytes) — **hint bits**: cached commit status of xmin/xmax (HEAP_XMIN_COMMITTED, HEAP_XMAX_COMMITTED, …), null-bitmap presence, etc.
- **t_hoff** (1 byte) — offset where user data starts

The important part here for us is the xmin and xmax; on every different version of the same row, these values change, defining the validity time of each row, relying on ever-increasing transaction IDs:

- **INSERT** → new tuple, **t_xmin** = my txid, **t_xmax** = 0.
- **DELETE** → find the tuple, set **t_xmax** = my txid. The data stays on the page; it's just marked superseded-as-of-my-txid.
- **UPDATE** → DELETE + INSERT atomically: old tuple gets t_xmax = my txid, a *new* tuple is written with t_xmin = my txid, and the old tuple's t_ctid is pointed at the new one. The version chain is born.

It's literally multiple tuples on a page (or across pages), linked by t_ctid, each stamped with the xmin/xmax range during which it was the live version. For example, in the insert:

```sql
postgres=# BEGIN;
BEGIN
postgres=*# SELECT pg_current_xact_id();
 pg_current_xact_id
--------------------
                774
(1 row)

postgres=*# INSERT INTO accounts VALUES (4, 'alice', 1000.00);
INSERT 0 1
postgres=*# SELECT ctid, xmin, xmax FROM accounts WHERE name = 'alice';
 ctid  | xmin | xmax
-------+------+------
 (0,4) |  774 |    0
(1 row)

postgres=*# COMMIT;
COMMIT
```

## Snapshots Isolation

The idea is the guarantee that each transaction reads from a consistent snapshot of the database. It sees all data committed at the moment its snapshot is taken, and nothing committed by other transactions afterward. Even if the data is subsequently changed by another transaction, each transaction sees only the old data from that particular point in time.

Different transactions can hold snapshots taken at different moments — each internally consistent, none seeing the others' later writes. MVCC manages both committed and uncommitted versions of data, associating each version with the transaction that created it.

The most recent committed version is treated as the current value, while any in-progress (uncommitted) version is visible only to the transaction that created it. The transaction manager's main objective is to maintain at most one uncommitted value per item at any given time, ensuring data consistency and isolation for concurrent transactions.

All changes made by a transaction are labeled with its **txid**; each transaction receives a unique, incrementing transaction ID (txid) upon starting, ensuring visibility rules can be enforced. The visibility rule: a tuple is visible to you if its *xmin* committed before your snapshot and its *xmax* either didn't commit or is still running.

```sql
CREATE EXTENSION IF NOT EXISTS pageinspect;
CREATE TABLE accounts (id int, name text, balance numeric);

--- t1
BEGIN;
INSERT INTO accounts VALUES (1, 'alice', 1000.00);
SELECT pg_current_xact_id();
 pg_current_xact_id
--------------------
                783

--- t2
BEGIN;
INSERT INTO accounts VALUES (2, 'bob', 100.00);
SELECT pg_current_xact_id();
 pg_current_xact_id
--------------------
                784
COMMIT;
```

A single data page may store multiple versions of a row, but each transaction can see only one version: the one **visible** in its snapshot. As transactions execute, they assemble a view of the database from all row versions considered visible at the time their snapshot is taken.

```sql
--- tobserver
BEGIN ISOLATION LEVEL REPEATABLE READ;
SELECT pg_current_snapshot();
 pg_current_snapshot
---------------------
 783:785:783 #  xmin:783, xmax:785, xip_list:783 (t1 still open)

--- t3
BEGIN;
UPDATE accounts SET balance = balance + 100 WHERE id = 2;
SELECT pg_current_xact_id();
 pg_current_xact_id
--------------------
                785
(1 row)
COMMIT;
```

Concretely, the snapshot is (xmin, xmax, xip\[\]): the lowest active txid boundary, the next-unassigned txid upper boundary, and a list of in-progress/active txids, and it's possible to test each tuple against it.

In this example, **T1 (xid 783)** inserts Alice and then just... sits there, uncommitted. **T2 (xid 784)** inserts Bob and commits right away. Then, in a third session, an Observer opens a Repeatable Read transaction and freezes a snapshot: 783:785:783. At the instant the snapshot was taken:

- **xmin = 783** — the oldest transaction still considered in-progress. Everything below 783 is settled history.
- **xmax = 785** — the first txid not yet handed out. Anything at 785 or above hasn't happened from the **snapshot's point of view**; it's the future.
- **xip = \[783\]** — the explicit list of transactions that are *in flight* at snapshot time. T1 is on it, because T1 is still open. (T2/784 already committed, so it's not here; it sits right at the xmax boundary.)

```sql
SELECT lp, t_xmin, t_xmax, t_ctid,
       (t_infomask & 256)  <> 0 AS xmin_committed,   -- HEAP_XMIN_COMMITTED (0x0100)
       (t_infomask & 1024) <> 0 AS xmax_committed    -- HEAP_XMAX_COMMITTED (0x0400)
FROM   heap_page_items(get_raw_page('accounts', 0))
WHERE  t_xmin IS NOT NULL
ORDER  BY lp;
 lp | t_xmin | t_xmax | t_ctid | xmin_committed | xmax_committed
----+--------+--------+--------+----------------+----------------
  1 |    783 |      0 | (0,1)  | f              | f
  2 |    784 |    785 | (0,3)  | t              | f
  3 |    785 |      0 | (0,3)  | f              | f
(3 rows)
```

A snapshot isn't "the latest committed data." It's a verdict ***FROZEN AT ONE INSTANT PER TRANSACTION;*** the isolation level decides how often that transaction refreshes it.

## Vacuum

It reclaims storage occupied by dead tuples. In normal PostgreSQL operation, tuples that are deleted or obsoleted by an update are not physically removed from their table; they remain present until a VACUUM is done. Therefore, it's necessary to perform VACUUM periodically, especially on frequently updated tables.

Routine vacuuming is handled by the vacuum process. It scans the entire table, removing obsolete heap tuples and their associated index entries. Vacuuming runs concurrently with other database activity, so regular read and write operations on tables and indexes remain possible during a vacuum. However, some commands, such as CREATE INDEX and ALTER TABLE, cannot be executed at the same time as a vacuum.

A tuple is reclaimable only when it's dead; **no transaction can ever see it**, which happens two ways:

1. its xmax is a **committed** delete older than the cutoff (deleted or superseded)
2. its xmin **aborted** — the insert rolled back, so the row is dead on arrival, removable *regardless of* xmax.

**lp 2 (Bob v1,** xmin 784, xmax 785) — the *only* dead tuple. 785 committed and superseded it, so once the cutoff passes 785, it's reclaimable.

```sql
VACUUM VERBOSE accounts;
INFO:  vacuuming "postgres.public.accounts"
INFO:  finished vacuuming "postgres.public.accounts": index scans: 0
pages: 0 removed, 1 remain, 1 scanned (100.00% of total), 0 eagerly scanned
tuples: 1 removed, 2 remain, 0 are dead but not yet removable
removable cutoff: 786, which was 0 XIDs old when operation ended
new relfrozenxid: 786, which is 3 XIDs ahead of previous value

SELECT lp, t_xmin, t_xmax, t_ctid,
       (t_infomask & 256)  <> 0 AS xmin_committed,   -- HEAP_XMIN_COMMITTED (0x0100)
       (t_infomask & 1024) <> 0 AS xmax_committed    -- HEAP_XMAX_COMMITTED (0x0400)
FROM   heap_page_items(get_raw_page('accounts', 0))
WHERE  t_xmin IS NOT NULL
ORDER  BY lp;
 lp | t_xmin | t_xmax | t_ctid | xmin_committed | xmax_committed
----+--------+--------+--------+----------------+----------------
  1 |    783 |      0 | (0,1)  | t              | f
  3 |    785 |      0 | (0,3)  | t              | f
(2 rows)
```

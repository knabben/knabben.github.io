+++
title = "Transaction Anomalies and Isolation Levels"
description = "What lost updates, dirty reads, write skew and phantoms are, and which isolation levels prevent them."
date = 2026-06-12

[taxonomies]
tags = ["databases", "transactions", "postgresql"]
series = ["Distributed engineering"]

[extra]
first_published = "https://www.linkedin.com/pulse/transaction-anomalies-isolation-levels-amim-knabben-sgscf/"
+++

*This article first appeared [on LinkedIn](https://www.linkedin.com/pulse/transaction-anomalies-isolation-levels-amim-knabben-sgscf/) on 12 June 2026.*

Two transactions that do not access the same data, or are both read-only, can run in parallel without conflict. Concurrency issues arise when one transaction reads data that is being modified by another, or when both transactions modify the same data.

Concurrency bugs are challenging because they often result from timing issues between transactions. Transaction isolation aims to make concurrency invisible, but achieving full isolation, such as serializable isolation, impacts performance. As a result, databases often default to weaker isolation levels.

The weak isolation levels trade off strong data consistency for higher concurrency and performance. They let the effects of concurrent transactions show through, leading to anomalies such as lost updates, dirty reads, non-repeatable reads, phantoms, and write skew. Serializable is the level where those anomalies stop.

Transactions that are each correct on their own can still produce incorrect results when run concurrently. These concurrency anomalies, also called phenomena, are what isolation levels are defined to prevent.

## Concurrency Anomalies

A fundamental computing pattern is the **Read-Modify-Write (RMW) pattern**, in which a system reads a data value, modifies it locally, and writes the updated value back to its original location. Several anomalies are just this cycle going wrong under concurrency.

A few rules to tell them apart:

- **Dirty write** — same object, overwrites *uncommitted* data.
- **Lost update** — same object, overwrites *committed* data (the read-modify-write race).
- **Write skew** — *different* objects, shared read premise, breaks a cross-row invariant.

### Lost updates

When two transactions read the same value and both modify it, the second write can overwrite the first, causing the initial update to be lost without notice.

A classic example of a **read-modify-write** race condition occurs when two transactions read an account balance of $1000, and both add $100. The final balance becomes $1100 instead of $1200, resulting in a $100 loss for the customer.

Lost updates are forbidden by the standard at all isolation levels. Yet PostgreSQL's Read Committed permits them. This shows up anywhere you increment a counter or adjust a balance: read the current value, compute the new one, write it back.

```sql
# T1
=> SELECT amount FROM accounts WHERE id = 1;
=> UPDATE accounts SET amount = 1000 + 100 WHERE id = 1
   RETURNING amount;

-- 1100
=> COMMIT;


# T2 (parallel)
=> SELECT amount FROM accounts WHERE id = 1;
=> UPDATE accounts SET amount = 1000 + 100 WHERE id = 1
   RETURNING amount;
=> COMMIT;
```

### Dirty Read

A transaction reads another transaction's uncommitted changes, which may still be rolled back, so the reader may act on a value that never really existed. The SQL standard permits dirty reads only at the Read Uncommitted isolation level.

PostgreSQL forbids them at every level: you can request Read Uncommitted, but it behaves exactly like Read Committed, because under MVCC an uncommitted row version is never visible to other transactions.

```sql
# T1: NOT committed
=> BEGIN;
=> UPDATE accounts SET amount = amount - 200 WHERE id = 1;   -- alice: 1000 -> 800
=> SELECT * FROM accounts WHERE client = 'alice';
   amount = 800.00
-- T1 sees its OWN uncommitted change (always allowed)

# T2: parallel, Read Committed
=> BEGIN;
=> SELECT * FROM accounts WHERE client = 'alice';
   amount = 1000.00
-- T2 still sees the OLD committed value -> NO dirty read
```

### Dirty Writes

A dirty write is like a dirty read, but for writes: one transaction overwrites a value that another transaction has written but not yet committed. If the first transaction then rolls back, or if both transactions write to several objects, the result can be a mix of the two that neither intended. The Read Committed isolation level and stronger levels prevent dirty writes, usually with row locks: the second write waits until the first transaction commits or aborts.

### Non-repeatable read (read skew)

A non-repeatable read occurs when a transaction reads a row, another transaction updates or deletes that row and commits, and the first transaction then reads the same row again and receives a different result. This anomaly leads to inconsistent views of the data within the same transaction.

It happens when reading the same row twice, while another transaction updates (or deletes) it between the reads and commits the change. Consequently, the first transaction gets different results.

```sql
# T1 (Read Committed)
=> BEGIN;
=> SELECT amount FROM accounts WHERE id = 1;   -- reads 1000

# T2 commits in between:
=> UPDATE accounts SET amount = 800 WHERE id = 1;
=> COMMIT;

# T1 continues
=> SELECT amount FROM accounts WHERE id = 1;   -- reads 800  <- same row, different value
=> COMMIT;

-- T1 read account 1 twice in one transaction and got two different answers.
```

### Write Skew

Write skew occurs when two transactions read overlapping rows and then each writes to different rows, together breaking a constraint or invariant that spans those rows. It generalizes the lost-update problem: two transactions read the same objects, and each updates some of them, possibly different ones.

If they update *the same* object, you get a dirty write or a lost update depending on timing; if they update *different* objects under a shared premise, you get write skew.

### Phantom Read

A phantom read occurs when a transaction re-runs a query over a search condition and finds a different set of rows than before, because another transaction inserted (or deleted) rows matching that condition and committed in between.

The SQL standard permits phantoms at Repeatable Read and below; **PostgreSQL prevents them at Repeatable Read**, because its Repeatable Read is Snapshot Isolation — the re-run query reads from the same frozen snapshot, so newly committed matching rows stay invisible.

```sql
# T2 (REPEATABLE READ)
=> BEGIN ISOLATION LEVEL REPEATABLE READ;
=> SELECT count(*) FROM accounts WHERE client = 'bob';   -- 2

# T1 (parallel) inserts a THIRD bob account and commits:
=> INSERT INTO accounts VALUES (4, 'bob', 100.00);
=> COMMIT;

# T2 continues
=> SELECT count(*) FROM accounts WHERE client = 'bob';   -- still 2, not 3
=> COMMIT;
```

## Transaction Isolations

### Read Committed

Read Committed is a very popular isolation level, the default in PostgreSQL, and makes two guarantees: when reading from the database, you will see only data that has been committed (no dirty reads); when writing to the database, you will overwrite only data that has been committed (no dirty writes).

In PostgreSQL, read-uncommitted transactions are treated as read-committed.

Yet quite a few anomalies can happen; it DOES NOT prevent **lost updates**, **non-repeatable reads**, **phantom reads**, or **write skew**.

### Serializable

```sql
BEGIN TRANSACTION ISOLATION LEVEL SERIALIZABLE;
...
COMMIT;
```

The strictest level. It fully emulates serial execution, ensuring that the outcome of concurrent transactions is identical to that of running them one after another. The database guarantees that if the transactions behave correctly when run individually, they continue to do so when run concurrently, preventing all possible race conditions.

There are three possible implementations of this level: running transactions in serial order, two-phase locking (pessimistic), and serializable snapshot isolation (SSI), an optimistic concurrency control technique used by PostgreSQL.

None of the anomalies are allowed; the trade-off is performance.

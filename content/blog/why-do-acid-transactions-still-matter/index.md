+++
title = "Why Do ACID Transactions Still Matter on Modern Databases?"
description = "What atomicity, consistency, isolation and durability guarantee, and what they cost."
date = 2026-06-03

[taxonomies]
tags = ["databases", "transactions", "cockroachdb"]
series = ["Distributed engineering"]

[extra]
first_published = "https://www.linkedin.com/pulse/why-do-acid-transactions-still-matter-modern-amim-knabben-dafgf/"
+++

*This article first appeared [on LinkedIn](https://www.linkedin.com/pulse/why-do-acid-transactions-still-matter-modern-amim-knabben-dafgf/) on 3 June 2026.*

Partial failures aren't sporadic. They're guaranteed to happen. Eventually, networks drop packets, latency can never be zero, and hardware will fail. Databases have lived with this since the 1970s, and the answer has barely changed: group your operations into a Transaction, and if it aborts for any reason, just retry it.

A transaction is an abstraction. It makes a group of Operations behave as a single atomic unit. All of them commit, or none do. It's a simplifying abstraction. That lets the application pretend two hard realities don't exist: concurrency anomalies (other transactions interfering with yours) and partial failures (a crash halfway through a write). To summarize, the transaction can be seen as a logical unit of work that must succeed or fail as a unit.

They are clearly not free, and transactions have a performance cost to guarantee a certain level of reliability. The database buys it with locks, snapshots, and conflict detection, and you pay in throughput. For this reason, not all operations require transactions; simpler read-write applications for single records can be implemented directly.

None of this is new. IBM's System R introduced transactions in the mid-1970s as the first SQL database, and PostgreSQL, MySQL, Oracle, and SQL Server have carried them ever since. The NoSQL wave around 2009 traded them away for replication and sharding by default — then spent the following years rediscovering why they mattered. By 2011, NewSQL had brought ACID back to distributed, scale-out systems.

Around 1980, Jim Gray articulated the core principles of transaction processing; these principles are part of the well-known ACID: atomic, consistent, isolated, and durable transactions, omitting isolation. The acronym was coined two years later by Härder and Reuter. Still, there are different interpretations in these databases. Our examples run cockroachDB on Docker, following the instructions below:

<https://www.cockroachlabs.com/docs/v26.2/start-a-local-cluster-in-docker-linux>

## Atomic (all or nothing)

This all-or-nothing transaction procedure can also be seen as **Abortability**. If anything fails mid-transaction, everything rolls back, and it is safe to retry. Atomic in this sense means something cannot be broken into smaller parts, so partial failures aren’t allowed. If a transaction begins execution but fails for whatever reason, any changes it made must be undone. It happens regardless of whether the transaction itself failed, or the database crashed midway.

Atomicity describes what happens when a client attempts to make multiple writes, but a fault occurs after some have been processed. It ensures that both operations are completed successfully, or neither is. If the system fails after subtracting from the first account but before crediting the second, the database will automatically revert the entire transaction.

```sql
CREATE DATABASE bank;
CREATE TABLE bank.accounts (id INT PRIMARY KEY, balance DECIMAL);
BEGIN;
   UPDATE accounts SET balance = balance - 100 WHERE id = 1;
   UPDATE accounts SET balance = balance + 100 WHERE id = 2;
COMMIT;
```

## Consistency (a correct transformation)

ACID consistency means that certain statements about your data must always be true. In the previous example, the balances that must enforce the invariants are typically declared as constraints and included in the schema.

The **odd one out**: it's the app's responsibility (e.g., ORM), not a database property provided directly by the machinery.

```sql
CREATE TABLE bank.accounts (
   id INT PRIMARY KEY,
   balance DECIMAL CHECK (balance >= 0)
);
```

## Isolation (don’t bother me)

This property guarantees concurrent transactions don't step on each other; the result is as if they ran one at a time. The perfect isolation between transactions is called serializable isolation and creates some restrictions on concurrent data processing. Many databases adopted lower levels of isolation or allowed applications to choose from various isolation levels.

Isolation levels specify how transactions interact with data that other concurrent transactions are modifying. CockroachDB gives two isolation levels - for now, they are defined in the query:

```sql
BEGIN;
SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;
COMMIT;
```

## Durability (effects survive failures)

Once data is committed, it persists even if a crash occurs—whether stored on disk or replicated. However, durability is not absolute; it exists on a spectrum. Committed changes are written to durable storage, ensuring the database can recover them after a crash.

For example, in PostgreSQL, once a transaction is committed, those changes are preserved and rely on Write-Ahead Logging (WAL): at commit, the WAL records are flushed to disk, allowing PostgreSQL to replay them and recover changes even if the data pages themselves haven’t been updated yet.

## Transaction Granularity

**Single object**: Even a single document write needs atomicity and isolation (on a document store, don't let a reader see a half-written JSON object). Most NoSQL systems give you this much, and for a simple access pattern, it's normally all you need. Atomicity comes from a log used for crash recovery; isolation from a lock on each object so only one thread or coroutine touches it at a time. Some stores go further with conditional writes (CAS): write the value only if no one else has changed it since you read it.

**Multi-object** — Great power, with the real cost. Many writes span several objects that must remain consistent with one another: foreign-key references, denormalized counters, secondary indexes. You *could* push that coordination into the application, but it's error-prone, and there's no standard way to handle a failure halfway through. Even for the database, it's hard — it first has to know which reads and writes belong to the same transaction. This is where transactions earn their keep.

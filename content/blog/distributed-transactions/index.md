+++
title = "Distributed Transactions"
description = "Two-phase commit, CockroachDB parallel commits, and why 2PC and consensus work together."
date = 2026-06-30

[taxonomies]
tags = ["databases", "distributed-systems", "transactions", "cockroachdb"]
series = ["Distributed engineering"]

[extra]
first_published = "https://www.linkedin.com/pulse/distributed-transactions-amim-knabben-6n03f/"
+++

*This article first appeared [on LinkedIn](https://www.linkedin.com/pulse/distributed-transactions-amim-knabben-6n03f/) on 30 June 2026.*

We have reviewed how a transaction is treated on a single-node setup. Now, what happens when a transaction spans multiple nodes? Imagine a transaction that needs to update several shards in a distributed database, or a global secondary index where the index entry might reside on a different node than the primary data. This scenario is known as a **distributed transaction**, and ensuring *atomicity* across nodes introduces an entirely new set of challenges.

On a single node, atomicity is typically handled by the storage engine. Atomicity hinges on a single durable event: the commit record being appended to the write-ahead log. Once that record is fsync'd, the transaction is committed. This order ensures that either all changes appear or none do, preserving the *all-or-nothing* guarantee. In a distributed transaction, however, determining whether a transaction has truly committed is far less straightforward. Simply sending a commit request to each node and letting them commit independently is not enough. Some nodes might successfully commit while others might fail, leading to an inconsistent state.

Parallel and distributed databases both rely on multiple nodes, each of which can fail independently. However, a key difference is that distributed databases typically incur much higher remote-access latency and lower bandwidth than parallel databases, where all nodes reside within the same data center. While issues like network partitions and message delays are less common within a single data center, they are still possible, especially across geographically dispersed sites. Regardless, transaction processing must handle these failures correctly whenever they arise.

A better approach for this scenario is to ensure that the nodes involved in a transaction either all commit or all abort and to prevent a mixture of the two. Achieving this is known as the atomic commitment problem, and mechanisms have been implemented to address it.

## Two-Phase Commits

To ensure atomicity, all nodes on which a transaction T is executed must agree on the final outcome. T must either commit at all nodes or abort at all nodes.

To ensure this property, T's transaction coordinator must execute a commit protocol. Among the simplest and most widely used commit protocols is the two-phase commit protocol (2PC), an algorithm for achieving atomic transaction commit across multiple nodes. It is a classic algorithm in distributed databases. Some databases use 2PC internally, while applications can access it through XA transactions, such as those supported by the Java Transaction API, or via WS-AtomicTransaction for SOAP-based web services.

2PC introduces a new component absent from single-node transactions: the **coordinator** (or transaction manager), which oversees the distributed transaction alongside the participants. The coordinator is often implemented as a library within the same application that requests the transaction, but it can also be a separate process or service, or a built-in system within the database.

2PC (Two-Phase Commit) is necessary because of **sharding**: data is split across multiple nodes; row A might live on node 1, row B on node 2, each holding part of the dataset. When a transaction spans both, it needs an atomic commit across all involved nodes. This creates the unanimity problem: every participant must agree to commit, or the transaction is aborted. That’s what 2PC solves.

{{ <site.figure src="images/two-phase-commit.gif" alt="Sequence diagram: the coordinator sends prepare T to nodes N1 and N2, both answer ready T, then the coordinator sends commit T and both nodes commit" caption="Two-Phase Commit workflow" /> }}

## CockroachDB Parallel Commits

At the start of a transaction, before its outcome is certain, the leaseholder creates tentative changes called **write intents**. These are provisional, MVCC-compliant versions of the records that indicate a transaction’s pending status. Writing intents during a transaction is like the “**prepare**” phase of 2PC: each participant records readiness to commit, but no changes are final yet. Marking the transaction record as committed is analogous to the “**commit**” phase, which finalizes changes once everyone agrees.

Typically, a distributed transaction needs at least two round trips to commit; this is the foundation of the classic Two-Phase Commit (2PC) protocol. To reduce visible latency, CockroachDB introduces Parallel Commits, a protocol that allows one round trip to be hidden from the client’s perspective. The core idea of Parallel Commits is that the gateway (transaction manager/coordinator) can acknowledge success to the client as soon as it’s guaranteed the transaction can no longer abort, even if the commit is not yet fully complete. Any remaining steps happen in the background, provided the result is now inevitable.

```sql
> CREATE TABLE accounts (id INT PRIMARY KEY, balance INT);
> INSERT INTO accounts VALUES (1, 100), (2, 100), (3, 100);

-- split into 3 ranges: (-inf,2), [2,3), [3,+inf)
> ALTER TABLE accounts SPLIT AT VALUES (2), (3);

-- confirm id=1, id=2, id=3 each sit on a different range

> SHOW RANGES FROM TABLE accounts;
      start_key      |   end_key    | range_id | replicas | replica_localities | voting_replicas | non_voting_replicas | learner_replicas |    split_enforced_until
---------------------+--------------+----------+----------+--------------------+-----------------+---------------------+------------------+-----------------------------
  <before:/Table/79> | …/1/2        |       82 | {1}      | {""}               | {1}             | {}                  | {}               | NULL
  …/1/2              | …/1/3        |       83 | {1}      | {""}               | {1}             | {}                  | {}               | 2262-04-11 23:47:16.854776
  …/1/3              | <after:/Max> |       84 | {1}      | {""}               | {1}             | {}                  | {}               | 2262-04-11 23:47:16.854776
(3 rows)

Time: 7ms total (execution 6ms / network 0ms)
```

Run the distributed transaction and enable tracing:

```sql
SET tracing = on, kv;

BEGIN;
UPDATE accounts SET balance = balance - 30 WHERE id = 1;
UPDATE accounts SET balance = balance + 10 WHERE id = 2;
UPDATE accounts SET balance = balance + 20 WHERE id = 3;
COMMIT; // 2PC a

SET tracing = off;
```

Check the tracing related to the 2PC and sharding procedure; select the tracing:

```sql
> SELECT age, operation, message
FROM [SHOW TRACE FOR SESSION]
WHERE message NOT ILIKE '%SHOW %'                 -- SHOW database / SYNTAX / STATUS / STATISTICS echoes
  AND message NOT ILIKE '%executing Sync%'        -- pgwire sync chatter
  AND message NOT ILIKE '%QUERY STATISTICS%'
  AND message NOT ILIKE '%TRANSACTION STATUS%'
  AND message NOT ILIKE '=== SPAN START: sql txn ==='
  AND message NOT ILIKE '=== SPAN START: commit sql txn ==='
ORDER BY age;
```

Table **104** = accounts, primary index **1** and ids **1-r85**, **2-r83**, **3-r84** and keys /Table/104/1/{1,2,3}/0.

Repeats identically for id=1 (range r85), id=2 (range r83), id=3 (range r84).

```text
1) Three UPDATEs: locking READ + BUFFERED write (NO consensus yet)

For id=1

1.1) colbatchscan | Scan /Table/104/1/1/0 lock Exclusive (Block, Unreplicated)

-- the read takes an EXCLUSIVE lock on the row (read-modify-write under SERIALIZABLE must block any concurrent writer, this is what prevents a lost update)

1.2) dist sender send | key: /Table/104/1/1/0, desc: r85:/Table/104{-/1/2} [(n1,s1):1, next=2, gen=2]

-- routed to range r85. (id=2 → r83, id=3 → r84. Three ranges = three shards.)

1.3) Batch | executing Get(Exclusive,Unreplicated) [/Table/104/1/1/0], [txn: e146239f], [can-forward-ts], [max_span_request_keys: 0], [target_bytes: 10485760]

 1.4) Batch | txn e146239f acquiring Unreplicated Exclusive lock on /Table/104/1/1/0

 -- Unreplicable lock: lives only in the leaseholder's in-memory lock table. Cheap, fast, NOT durable, NOT through Raft. Held only until commit.

1.5) colbatchscan | fetched: /accounts/accounts_pkey/1/balance -> /100
1.6) update |  Put /Table/104/1/1/0 -> /TUPLE/2:2:Int/70
1.7) txn coordinator send |  txn write buffer modified the batch; fully buffered: Put:1

-- the write is NOT sent to KV. It sits in the gateway write buffer. Nothing is replicated. No transaction record exists yet.
```

Commit Phase in one batched flush, parallel commit with consensus:

```text
2.1) txn coordinator send | flushing 3 buffered requests in batch: Put [/Table/104/1/1/0], Put [/Table/104/1/2/0], Put [/Table/104/1/3/0], EndTxn(commit) [/Min], [txn: e146239f]

-- all three writes and the commit leave together, in one batch.

2.2) kv.DistSender |  r85: sending batch 1 Put, 1 EndTxn to (n1,s1):1

--  range r85 gets a Put AND the EndTxn, because the transaction record lives on the /Table/104/1/1/0

2.3) Batch | executing Put [/Table/104/1/1/0], EndTxn(parallel commit) [/Table/104/1/1/0], [txn: e146239f]

-- the literal PARALLEL COMMIT marker. EndTxn rides along with the first intent.

...

2.5) executeWriteBatch | flushing proposal to Raft x 3

-- each range replicates its intent + (on r85) the staging record. ONE round, in parallel.

2.6) local proposal | ack-ing replication success to the client; application will continue

-- the client is ACKed the instant the intents + staging record replicate.
One round of consensus, then return. Everything after is off the critical path.
```

## The need for 2PC and Consensus

A widely recognized issue with two-phase commit is that it **blocks**. After all participants have voted to commit, but before the coordinator announces the decision, the system enters a delicate state. If the coordinator crashes during this window, the outcome of the transaction becomes unknowable for the other nodes, so they can’t commit or abort. This stalls the transaction and any others that conflict with it; a stuck participant can hold its hold indefinitely, stalling a pileup.

Databases like CockroachDB layer 2PC atop a **consensus** protocol, making transaction state and write intents just as resilient and highly available as the rest of the system. In CockroachDB, both the transaction record and write intents are replicated, ensuring durability even in the event of failures. It works because 2PC and consensus are solving two different agreement problems with bars for success:

- **Sharding / 2PC**: participants hold *different* data; each is **essential** and requires **ALL** and unanimity. One participant unable to commit = whole transaction aborts. This only applies when the transaction goes multi-range.
- **Replication / Raft**: participants hold *copies of the same* data; each copy is redundant; only a **majority** is needed to form a quorum. A minority failing is fine; the majority still holds the data.

So CockroachDB runs both at once: 2PC *across* the ranges, Raft *within* each range. Different data needs everyone; copies of the same data need only a majority.

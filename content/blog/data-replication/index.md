+++
title = "Data Replication"
description = "Single-leader, leaderless and multi-leader replication, and how each handles failures."
date = 2026-07-23

[taxonomies]
tags = ["databases", "distributed-systems", "replication"]
series = ["Distributed engineering"]

[extra]
first_published = "https://www.linkedin.com/pulse/data-replication-amim-knabben-ffiaf/"
+++

*This article first appeared [on LinkedIn](https://www.linkedin.com/pulse/data-replication-amim-knabben-ffiaf/) on 23 July 2026.*

In data replication, a copy of the same data is maintained on multiple machines connected through a network. This approach offers several advantages, such as keeping data geographically close to users, enabling system functionality despite partial failures, and allowing the system to scale by adding machines that can serve read requests.

A major challenge in replication is managing constant data changes. One key trade-off involves choosing between synchronous and asynchronous replication methods between the leader and replica nodes. Also, replication lags can be addressed with a few database techniques that provide strong consistency guarantees for replicas, including linearizability and ACID transactions.

## Single Leader Replication

Many database management systems use replication, often employing a leader/replica (formerly known as master/slave) relationship between the original database (the leader) and its copies (the replicas). The primary database typically handles all write operations, while replicas receive updates from the primary and only process read requests. Data-modifying commands (such as insert, delete, or update) must be directed to the primary. Since most applications require far more reads than writes, systems usually deploy more replicas than primary databases.

In a cluster, nodes may go down due to faults or planned maintenance. When a follower node fails, it retains a log of data changes received from the leader, allowing it to recover quickly by replaying changes up to the last known transaction point. However, a leader failure poses a greater challenge: one of the followers must be promoted to leader, clients must be redirected to send writes to the new leader, and other followers need to start replicating from this new leader. This process is known as failover.

Another potential problem is when two nodes simultaneously believe they are the leader, a situation known as split brain. For example, if the leader experiences disk I/O issues and a follower is promoted, the original leader may recover while the new leader is active. If both continue accepting write operations, their data can diverge, creating a risk of data loss when leadership is eventually resolved.

*Write-Ahead Logging* (WAL) is a widely used technique for maintaining data integrity. The core idea behind WAL is that any changes to data files, such as tables and indexes, are only applied after those changes have first been recorded in a log and the corresponding WAL records are safely stored on disk. By following this approach, the database does not need to write all data pages to disk with every transaction commit. Instead, in the event of a crash, the system can recover by replaying the log and reapplying any changes that were not yet written to the data files. This process, known as roll-forward recovery or REDO, ensures the database can be reliably restored.

If a database is sharded, each shard has a different leader.

{{ <site.figure src="images/single-leader.gif" alt="A client writes to one leader, which streams changes asynchronously to three read-only followers" caption="Single Leader Replication via WAL" /> }}

## Leaderless Replication

Clients send each write to several nodes and read from several nodes in parallel in order to detect and correct nodes with stale data. Dynamo-style databases eliminate the concept of a single leader, allowing replicas to accept writes directly from clients. Examples of this approach include Riak and Cassandra.

In Cassandra, data partitions are replicated to nodes throughout the ring (consistent hashing), ensuring high availability for systems that depend on this feature. Replication settings are defined at the keyspace level and determine how Cassandra manages data replication. The NetworkTopologyStrategy mode is the replication strategy for production environments. It is data center and rack aware, distributing data replicas across multiple data centers and racks to improve resilience. This configuration aims to ensure sufficient physical separation of replicas, minimizing the risk that a single outage or incident affects multiple replicas.

{{ <site.figure src="images/leaderless.gif" alt="A client sends each write to replicas A, B and C in parallel and waits for two acknowledgements" caption="Leaderless Replication" /> }}

One major advantage of leaderless architecture is its increased resilience. Since there is no need for failover and requests are sent to multiple replicas in parallel, the slowdown or unavailability of a single replica has minimal effect on overall response times.

Clients simply rely on the responses from the fastest replicas. This technique, known as **request hedging**, can significantly reduce tail latency.

## Multi-Leader Replication

Clients can send writes to any of several leader nodes, each capable of accepting write operations. These leaders continuously exchange data change events with one another and with follower nodes. This setup is perfect for Geographically Distributed Operations with low-latency writes per region.

For high availability, the system must prevent data loss and remain accessible even if a node fails. This necessitates maintaining multiple data copies, with all nodes running identical services. Most active-active database systems are eventually consistent. Without a primary node, conflicting updates may be processed by different nodes. Resolving these conflicts often involves discarding one of the conflicting updates.

So, CockroachDB uses a distributed consensus mechanism called multi-active. Similar to active-active systems, all replicas can process requests, but an update is only accepted if a majority of voting replicas confirm it. Not all replicas are required to vote. Nonvoting replicas are valuable in globally distributed systems, as they enable low-latency reads in remote regions without involving those regions in write consensus. CockroachDB replicates data at the range level, with each range replicated independently. At any given time, one node manages changes to a specific range, but there is no single primary node for the entire cluster.

{{ <site.figure src="images/multi-leader.gif" alt="US and EU regions each have a leader taking local writes; the leaders replicate to each other asynchronously and resolve conflicts" caption="Multi-Leader Regional Replication" /> }}

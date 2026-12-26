+++
title = "Reliable, Replicated, Redundant, And Fault-Tolerant"
description = "Linearizability, the Raft algorithm, and an etcd cluster losing and regaining quorum."
date = 2026-08-12

[taxonomies]
tags = ["distributed-systems", "consensus", "etcd"]
series = ["Distributed engineering"]

[extra]
first_published = "https://www.linkedin.com/pulse/reliable-replicated-redundant-fault-tolerant-amim-knabben-5rm0f/"
+++

*This article first appeared [on LinkedIn](https://www.linkedin.com/pulse/reliable-replicated-redundant-fault-tolerant-amim-knabben-5rm0f/) on 12 August 2026.*

In distributed systems, consistency is a central concern. Eventual consistency is often used in multi-leader and leaderless architectures, where applications must resolve conflicts arising from replicated data. In contrast, strong consistency is achieved in single-leader replication systems, allowing the application to operate as if it were interacting with a single node. This approach shifts the burden of data integrity away from the application but comes with a performance tradeoff.

In single-leader databases, all decisions are centralized in the leader. This centralization enables features such as linearizable operations, uniqueness constraints, and an ordered replication log; these are the basis of this post. If the leader fails or becomes unreachable due to a network partition, the system cannot make progress until a manual or automatic failover occurs. Consensus algorithms like Raft address this limitation by providing single-leader replication with automatic leader election and failover, ensuring continued availability without human intervention.

Consensus algorithms are meticulously engineered to prevent data loss during failover and to eliminate split-brain scenarios where multiple nodes might accept writes simultaneously. To achieve this, every write and linearizable read must be acknowledged by a quorum, usually a majority, of nodes. While this process can be costly, particularly over geographically distributed systems, it is essential for achieving the strong consistency and fault tolerance that consensus offers.

Despite their complexity, consensus algorithms represent a major advancement in distributed systems. They can be seen as "single-leader replication perfected," providing automatic failover during leader failure and guaranteeing that no committed data is lost while also preventing **split-brain** scenarios.

## Linearizability

From a client's perspective, linearizability offers valuable guarantees that simplify reasoning about system behavior. Linearizability provides the illusion that each operation applied by concurrent processes takes effect instantaneously at some point between its invocation and its response.

For example, consider a client completing a write at time point **t**1. A client issuing a read at **t2** (for **t2** > **t1**) should receive a value at least as recent as that write. The read might not actually complete until **t3**, but that makes no difference. Because the write already finished before the read began, linearizability guarantees the read returns it (or a newer value), however long the read takes. Without linearizability, the read could miss that already-completed write and return a stale value instead.

{{ <site.figure src="images/linearizability.png" alt="Timeline: a write of x = 1 completes at t1, and a read that starts later at t2 returns 1" caption="Linearizability's core promise is about completed operations: once a write has finished, any read that begins afterward must observe it." /> }}

In a linearizable system, once a client completes a write, all subsequent reads by any client must reflect that newly written value. This ensures the appearance of a single, up-to-date copy of the data, eliminating the risk of retrieving values from stale caches or replicas. Ultimately, linearizability guarantees recency.

## Raft algorithm

Distributed systems that must not lose data or disagree with themselves are usually built as **replicated state machines**. The idea:

- Each server holds an identical copy of a **state machine** (for etcd, a key-value store).
- Each server keeps a **lo**g of commands.
- If every server applies the *same commands in the same order*, and the state machine is deterministic, then every server ends up in the *same state*.

The hard part is keeping those logs identical across servers even when machines crash, messages are lost or reordered, and the network splits. That is the job of a consensus algorithm: it makes a collection of unreliable machines behave like a single reliable one, as long as a **majority** of them are up and can talk to each other.

Raft's central design decision is a **strong leader**: at any time, exactly one server is the leader, and all client requests and all log flow go *through* it. Data flows in one direction only: from the leader to the followers. Every server is always in exactly one of three states:

- **Leader** - Handles all client requests; replicates log entries; sends heartbeats. There is at most one per term.
- **Follower** - Passive. Only responds to requests from leaders and candidates. Never initiates anything.
- **Candidate** - A transient state used to campaign for leadership during an election.

Time in Raft is divided into terms, numbered with consecutive integers; each term begins with an election. If a candidate wins, they serve as leader for the rest of that term. Leaders assert authority by sending periodic **heartbeats** to all followers; if they keep receiving them, they stay a follower. If they do not receive them, they assume there's no viable leader and start an election. A candidate wins if it receives votes from a majority of the full cluster for the same term; each server votes for at most one candidate per term; majority voting guarantees at most one winner per term. While waiting to be voted, the candidate may receive AppendEntries from another server claiming to be the leader; if that leader's term is >= the candidate's own term, the candidate accepts it as legitimate and returns to follower.

Once a leader is elected, it serves client requests; each request contains a command to be executed by the replicated state machines: 1) the leader appends the command to its own log as a new entry. 2) sends an AppendEntries RPC to all followers to replicate the entry. 3) Once the entry is safely replicated to a majority of servers, the leader commits it: applies the command to its state machine and returns the result to the client. 4) Future AppendEntries RPC carry the leader's "commit index," so followers learn the entry is committed and apply it to their state machines too.

Crashes of followers and candidates are handled simply: the leader *retries indefinitely*. If a follower crashes and restarts, the retried AppendEntries/RequestVote eventually succeeds. A server that crashes *after* completing an RPC but *before* responding will receive the same RPC again, harmlessly, because Raft RPCs are **idempotent**: a follower receiving an RPC AppendEntries containing entries already in its log simply ignores those entries. Timing matters for *liveness* (not safety).

Sometimes you need to change the set of servers, replace a dead machine, or grow/shrink the cluster. You cannot just switch every server's configuration at once, because they won't all switch at the same instant. During the transition, there's a window where the *old* and *new* configurations could each independently elect a leader, two leaders for the same term a split-brain that violates safety. Raft solves this with joint consensus.

## Etcd usage

{{ <site.figure src="images/etcd-raft.gif" alt="Four etcd nodes, one dead: three of four are alive, so quorum is restored and the pending write commits in term 3" caption="Etcd RAFT in action" /> }}

Coordination services, such as etcd, are built on consensus algorithms. They offer features like locks, leases, failure detection, and change notifications, which are beneficial for managing the state of distributed applications. If you need to perform tasks that can be simplified to consensus and require fault tolerance, it's advisable to use a coordination service. While it cannot guarantee that you'll achieve the desired outcome, it will likely assist you in the process.

**Step 1 — Bootstrap a 3-node cluster**

```text
starting infra1 (client http://127.0.0.1:2379, peer http://127.0.0.1:2380, state=new)
starting infra2 (client http://127.0.0.1:3379, peer http://127.0.0.1:3380, state=new)
starting infra3 (client http://127.0.0.1:4379, peer http://127.0.0.1:4380, state=new)

== members (from http://127.0.0.1:2379) ==
ID, status, name, peer addrs, client addrs, is learner
│ 38eb89fe4e43caff │ started │ infra1 │ http://127.0.0.1:2380 │ http://127.0.0.1:2379 │      false │
│ c9e2892c3730ca2f │ started │ infra2 │ http://127.0.0.1:3380 │ http://127.0.0.1:3379 │      false │
│ ec78c0fc42310676 │ started │ infra3 │ http://127.0.0.1:4380 │ http://127.0.0.1:4379 │      false │

== endpoint status (shows current leader) ==
endpoint, id, is leader, is learner, raft term, raft index
│ http://127.0.0.1:2379 │ 38eb89fe4e43caff │  ...  │     false │      false │         2 │         14 │ ...
│ http://127.0.0.1:3379 │ c9e2892c3730ca2f │  ...  │     false │      false │         2 │         14 │ ...
│ http://127.0.0.1:4379 │ ec78c0fc42310676 │  ...  │      true │      false │         2 │         14 │ ...
```

All three agree on RAFT TERM: 2 and RAFT INDEX: 14. infra3 shows IS LEADER: true; the other two are false - Raft's leader election completed within milliseconds of startup. One node won a randomized-timeout race to become leader; the other two became followers that replicate whatever the leader appends to its log.

**Step 2 — Kill a node, watch quorum survive**

```text
killing idx=1
killed infra1 (pid 1466999)

== endpoint health (all known endpoints, dead ones will error) ==
{"level":"warn", ... ,"error":"...dial tcp 127.0.0.1:2379: connect: connection refused"}

endpoint, health, took, error
│ http://127.0.0.1:4379 │   true │   7.771812ms │                           │
│ http://127.0.0.1:3379 │   true │   7.375784ms │                           │
│ http://127.0.0.1:2379 │  false │ 5.015540513s │ context deadline exceeded │
```

Indistinguishable from a normal write when trying the operation. With 2 of 3 members still alive, that's still a **majority** (quorum for N=3 is 2), and since the *leader* wasn't touched, there's no election to run at all. The cluster genuinely didn't notice.

**Step 3 — Bring the dead node back**

**Step 4 — Grow to 4 members (even)**

```text
registering infra4 as a new member
Member c894b410ae2bdd09 added to cluster 3f2975ca82add56b

ETCD_NAME="infra4"
ETCD_INITIAL_CLUSTER="infra1=...,infra4=...,infra2=...,infra3=..."
ETCD_INITIAL_CLUSTER_STATE="existing"
starting infra4 (client http://127.0.0.1:5379, peer http://127.0.0.1:5380, state=existing)

== members == (infra1, infra2, infra3, infra4 — all started, 4 members)
== endpoint status == all four at RAFT INDEX 33, infra3 still leader
```

This is a real two-phase runtime membership change, not a restart: etcdctl member add first registers infra4's peer URL with the *existing* cluster (this itself required a majority to commit), and only then does a new etcd process start with --initial-cluster-state=existing meaning "don't bootstrap a new cluster, find the one that already knows about you and catch up." infra4 lands at the same RAFT INDEX: 33 as everyone else almost immediately.

Even if killing idx=1, 3, or 4 alive is still a majority, a 4-node cluster tolerates exactly the same one failure that a 3-node cluster does; you paid for the whole extra node and extra replication traffic on every write without additional fault tolerance.

Kill a second (of 4) - quorum lost; 2/4 is a tie, not a majority; writes fail after ~9 seconds.

```text
killing idx=2 (second node down, 2 of 4 remain)
killed infra2 (pid 1467017)

{"level":"warn", ..., "error":"rpc error: code = Unavailable desc = etcdserver: request timed out"}

Error: etcdserver: request timed out
etcdctl put quorum-lost should-hang  0.02s user 0.01s system 0% cpu 9.180 total
exit code: 1
```

**Step 5 — Recovery: does it come back?**

```text
starting infra1 ...
== members == infra1, infra2(dead), infra3, infra4
== endpoint health == infra2 (3379) still "connection refused"; other three true
== endpoint status ==
 http://127.0.0.1:2379  IS LEADER=false  RAFT TERM=3  RAFT INDEX=41
 http://127.0.0.1:5379  IS LEADER=false  RAFT TERM=3  RAFT INDEX=41
 http://127.0.0.1:4379  IS LEADER=true   RAFT TERM=3  RAFT INDEX=41
```

infra1 rejoined, giving 3 of 4 alive again (infra2 still dead) and quorum restored. RAFT TERM jumped from 2 to 3: while quorum was lost, the surviving nodes actually *did* try to run an election (followers always campaign once they stop hearing from a leader), it just couldn't produce a winner without a majority of votes. The moment infra1 came back, the pending election finally completed.

**Step 6 - go back to odd**

Etcd provides linearizability for all operations by default, ensuring strong consistency. However, this comes with a performance overhead, as linearized requests require processing through the Raft consensus protocol. For faster and more efficient reads, clients can opt for the serializable consistency mode, which may return stale data compared to the quorum but significantly reduces latency by bypassing live consensus.

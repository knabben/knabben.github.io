+++
title = "Database Sharding"
description = "Sharding methods, their trade-offs, and how consistent hashing limits data movement."
date = 2026-07-05

[taxonomies]
tags = ["databases", "distributed-systems", "sharding"]
series = ["Distributed engineering"]

[extra]
first_published = "https://www.linkedin.com/pulse/database-sharding-amim-knabben-d7zef/"
+++

*This article first appeared [on LinkedIn](https://www.linkedin.com/pulse/database-sharding-amim-knabben-d7zef/) on 5 July 2026.*

The primary purpose of sharding is to distribute data and query workloads evenly across multiple machines, preventing any single node from becoming overloaded. Achieving this requires selecting a sharding strategy tailored to your data and regularly rebalancing shards whenever nodes are added or removed from the cluster. This ongoing rebalancing is a crucial aspect of effective sharding.

Sharding is the process of horizontally partitioning data across several machines. Each shard contains a portion of the dataset, and together, all shards represent the complete dataset. Unlike simple partitioning, which remains within a single database instance, sharding distributes the workload across multiple independent databases.

Each shard operates as a standalone database, with its own CPU, memory, storage, and connection pool. Because no single machine contains all the data or manages all the requests, both storage capacity and read/write throughput can scale linearly as you add more shards.

While sharding addresses scalability challenges, it introduces new complexities. You must carefully choose a shard key, ensure queries are routed to the correct shard, prevent hotspots, and continually rebalance data as shards expand. Sharding can be quite complex. When your application was created, it was designed with the assumption that there was only one database containing all its data. However, once you shard a single relational database into two or more databases, every part of your application that interacts with data will require editing or rewriting. Additionally, you will need to write new application code to accommodate these changes.

{{ <site.figure src="images/hash-sharding.gif" alt="Keys pass through hash(key) % 3 and are routed to one of three shards; order:5 goes to shard 2" caption="3 shards on hash-key method" /> }}

## Common Sharding Methods and Challenges

- **Partition key choice:** Partitions can be determined using either a key range or a hash function. Key range partitioning enables efficient range scans but is susceptible to hotspots, whereas hash partitioning provides a more uniform data distribution at the expense of range scan performance. This foundational trade-off shapes the architecture of your system and codebase. For example, CockroachDB and HBase/Bigtable typically use range partitioning to support workloads that rely on range scans and sorted iteration. In contrast, Kafka, DynamoDB, and Cassandra (with the Murmur3Partitioner) rely on hash partitioning, which is optimized for point lookups by key and append-heavy workloads, where intra-partition ordering is the only requirement.
- **Skew/hot spots:** this issue is often referred to as the 'celebrity problem.' It occurs when certain keys, such as those representing popular users or frequently accessed records, receive disproportionate traffic. For example, sequential keys can create hotspots during appends, and read-heavy access can concentrate on a single key. Naive sharding schemes struggle to handle these hotspots effectively. To address this, several techniques are used. Systems may fan out read replicas specifically for known **hot keys,** or implement key-splitting, where a random suffix is added to hot keys so that requests are distributed across multiple virtual sub-keys, and results are merged on read. Advanced databases like DynamoDB and CockroachDB also employ adaptive, load-aware rebalancing. These systems detect small but heavily accessed ranges and split them further, regardless of their size, to distribute the load more evenly. For instance, DynamoDB uses adaptive capacity, whereas CockroachDB uses load-based splitting distinct from its size-based approach.
- **Manual sharding:** significantly increases operational complexity for engineering teams. It requires ongoing maintenance, careful coordination, and constant human intervention to handle data placement, scaling, and failure recovery. These manual processes can introduce errors and slow down development. As a result, most modern systems favor automated sharding solutions, which handle data distribution, scaling, and failover transparently, reducing the risk of human error and freeing teams to focus on building features rather than managing infrastructure.
- **Request routing:** refers to the process of directing client requests to the correct shard or node that holds the desired data. Effective request routing is essential for maintaining system performance and reliability in a sharded architecture. Approaches vary: some systems use a dedicated routing tier or a central coordination service, while others employ distributed techniques like gossip protocols to keep nodes informed about data locations. The choice of routing strategy affects latency, scalability, and fault tolerance.

## Consistent Hashing

Rebalancing is essential for maintaining a seamless experience with automatic sharding. Consistent hashing is a specialized technique designed to minimize disruption when the number of database nodes changes. Unlike traditional hash tables—where adding or removing a node usually requires nearly all keys to be reassigned—consistent hashing ensures that, on average, only a small fraction of keys (k/n, with k being the number of keys and n the number of slots) need to be moved. This makes scaling up or down much more efficient and reduces the operational overhead involved in rebalancing data.

In the context of consistent hashing, a virtual node (or vnode) is a logical representation of a physical server on the hash ring. Rather than assigning each server to just one spot on the ring, each server is associated with multiple virtual nodes, each mapped to a different point. This is typically done by hashing different variations of the server's identifier (like the database name). Using virtual nodes helps distribute data more evenly across servers, makes it easier to add or remove servers without causing large imbalances, and increases fault tolerance by reducing the impact if a single server fails.

```python
import hashlib
import bisect

def _hash(key: str) -> int:
    return int(hashlib.md5(key.encode()).hexdigest(), 16) % (2**32)

class ConsistentHashRing:

    def __init__(self, virtual_nodes_per_shard: int = 100):
        self.virtual_nodes_per_shard = virtual_nodes_per_shard
        self._ring_positions: List[int] = []
        self._ring: Dict[int, str] = {}

    def add_shard(self, shard_name: str) -> None:
        """Place virtual_nodes_per_shard for this shard on the ring."""
        for v in range(self.virtual_nodes_per_shard):
            pos = _hash(f"{shard_name}#{v}")
            self._ring[pos] = shard_name
            bisect.insort(self._ring_positions, pos)

    def get_shard(self, key: str) -> str:
        """
        Find the shard for a key: walk clockwise from key's hash
        position to the first shard point >= that position.
        """
        key_pos = _hash(key)

        # bisect_left finds the insertion point, first shard point
        # at or after key_pos. That's "walking clockwise".
        idx = bisect.bisect_left(self._ring_positions, key_pos)

        # WRAP: if key_pos is past every shard point, loop back to 0
        if idx == len(self._ring_positions):
            idx = 0
        return self._ring[self._ring_positions[idx]]
```

In this basic example, we set up 3 shards, each represented by 2 virtual nodes. When you hash a key, you can check which shard it maps to by finding the next available virtual node in the ring. This is typically done using a technique called 'bisect left,' which searches the sorted list of ring positions to locate the appropriate virtual node for your hashed key.

```python
ring = ConsistentHashRing(virtual_nodes_per_shard=2)
for shard in ("shard-1", "shard-2", "shard-3"):
   ring.add_shard(shard)

'''
# ring object
{
  654108078: 'shard-1',
  2150622062: 'shard-1',
  233087251: 'shard-2',
  3097593652: 'shard-2',
  3178311551: 'shard-3',
  479315356: 'shard-3'
}
'''

# bisect ring positions tree
[233087251, 479315356, 654108078, 2150622062, 3097593652, 3178311551]

# key = 2235230548
# idx = 4
# ring_positions = 3097593652  # closer to key or next available vnode

shard = ring.get_shard("order:123")
assert shard == "shard-2"
```

Consistent hashing offers several important benefits that make it a popular choice in distributed systems. First, it minimizes the number of keys that need to be moved when servers are added or removed, making scaling much smoother. Because data is distributed more evenly across all nodes, it's also easy to scale horizontally without worrying about overloading specific servers. Additionally, consistent hashing helps prevent hotspot issues, in which certain shards might become overloaded due to concentrated access to specific keys. For instance, if all the data for high-profile users like Katy Perry, Justin Bieber, and Lady Gaga were to end up on the same shard, that server could become a bottleneck. By spreading data more evenly, consistent hashing helps avoid these issues. For these reasons, distributed databases such as DynamoDB and CockroachDB rely on consistent hashing to manage their data distribution efficiently.

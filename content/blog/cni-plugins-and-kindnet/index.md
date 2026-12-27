+++
title = "CNI plugins and kindnet"
description = "Build pod networking by hand with network namespaces, then see how kindnet and the CNI plugins do it."
date = 2021-08-28
aliases = ["/2021/0828/"]

[taxonomies]
tags = ["kubernetes", "networking", "cni"]
series = ["Kubernetes networking"]

[extra]
migrated_from = "https://knabben.github.io/old-site/2021/0828/"
+++
## Introduction

With the rise of containers, network segmentation became necessary at the level of isolated applications. A network namespace is, logically, another copy of the network stack, with its own routes, firewall rules and network devices. By convention, a named network namespace (ns) is an object at /var/run/netns/, as we are going to see below. A few tools to manage netns at user-space level are described in \[1\].

A standard called CNI (Container Network Interface) was created, to formalize and create a baseline that consists of a specification and libraries for writing plugins to configure network interfaces in Linux containers, along with a number of supported plugins. CNI concerns itself only with network connectivity of containers and removing allocated resources when the container is deleted. Because of this focus, CNI has a wide range of support and the specification is simple to implement.

This post examines Kindnet, the CNI implementation of Kind \[3\], with the goal of understanding the main flows and showing a few tools to debug it.

## Network namespace

This blog post sums up the concept of network namespaces pretty well. \[4\]

Generally speaking, an installation of Linux shares a single set of network interfaces and routing table entries. … With network namespaces, you can have different and separate instances of network interfaces and routing tables that operate independent of each other.

So, based on \[5\], we can use a sequence of commands to create two network namespaces, called `ns1` and `ns2`, for illustration purposes. Create a virtual ethernet pair (veth); think of it as an ethernet cable between the host machine and the application’s namespace. It’s important to note that to link ALL namespaces we need a new device called a BRIDGE. This device has an IP and works as a new gateway.

```bash
# Create two namespaces: ns1 and ns2
$ ip netns add ns1
$ ip netns add ns2

# Create the veth pairs for namespace and for host 
$ ip link add veth10 type veth peer name veth11  # host -> ns1
$ ip link add veth20 type veth peer name veth21  # host -> ns2

# Add the veth pairs to the namespaces
$ ip link set veth11 netns ns1
$ ip link set veth21 netns ns2

# Configure the interfaces in the network namespaces with IP address
$ ip netns exec ns1 ip addr add 172.16.0.2/24 dev veth11  # add ip addr on ns1
$ ip netns exec ns2 ip addr add 172.16.0.3/24 dev veth21  # add ip addr on ns2

# Enabling the interfaces inside the network namespaces
$ ip netns exec ns1 ip link set dev veth11 up
$ ip netns exec ns2 ip link set dev veth21 up

# Create the bridge
$ ip link add name br0 type bridge

# Add the network namespaces interfaces to the bridge
$ ip link set dev veth10 master br0
$ ip link set dev veth20 master br0

# Assigning the IP address to the bridge
$ ip addr add 172.16.0.1/24 dev br0

# Enabling the bridge and interfaces connected to the bridge
$ ip link set dev br0 up
$ ip link set dev veth10 up
$ ip link set dev veth20 up

# "Setting the loopback interfaces in the network namespaces"
$ ip netns exec ns1 ip link set lo up
$ ip netns exec ns2 ip link set lo up

# Setting the default route in the network namespaces via bridge IP
$ ip netns exec ns1 ip route add default via 172.16.0.1 dev veth11
$ ip netns exec ns2 ip route add default via 172.16.0.1 dev veth21
```

It’s possible to test connectivity between the hosts with `ip netns exec ns1 ping -c 1 172.16.0.3`

## Kindnet

Now that there’s a better understanding of how it’s set up behind the scenes, this is an example diagram of a default Kind installation. The main responsibility of the CNI is to automate the life cycle of the container’s network by executing a list of pre-registered CNI plugins. The ADD/DELETE/CHECK commands are available for each plugin.

{{ <site.figure src="images/scheme1.png" alt="Two Kind workers with their network namespaces, veth pairs and routes" caption="Namespaces, veth pairs and routes on two Kind workers" light={true} /> }}

This is totally configurable via a sequence of plugins, but must follow the specification format to be parseable by the CRI runtime.

### CNI plugins and routing

As we can see in the image, Kind uses a simple approach, with only 3 plugins and no bridge involved. This is the configuration example for `kind-worker`; the plugins are explained in the next section:

```text
root@kind-worker:/# cat /etc/cni/net.d/10-kindnet.conflist
{
	"cniVersion": "0.3.1",
	"name": "kindnet",
	"plugins": [
	{
		"type": "ptp",
		"ipMasq": false,
		"ipam": {
			"type": "host-local",
			"dataDir": "/run/cni-ipam-state",
			"routes": [
				{ "dst": "0.0.0.0/0" }
			],
			"ranges": [
				[ { "subnet": "10.244.2.0/24" } ]
			]
		}
		,
		"mtu": 1500

	},
	{
		"type": "portmap",
		"capabilities": {
			"portMappings": true
		}
	}
	]
}
```

For now, note that a new container brings its pair of virtual interfaces, and that routing entries with the namespace IP are configured as part of the CNI setup. Another interesting route here is the CIDR using the other node as gateway.

Basically, Kindnet reconciles the nodes every 10 seconds. For the local node, it dumps the configuration below; for the others, it adds the CIDR routes mentioned above if they are not present.

#### PTP - Point To Point \[6\]

The ptp plugin creates a point-to-point link between a container and the host by using a veth device. One end of the veth pair is placed inside a container and the other end resides on the host. The host-local IPAM plugin can be used to allocate an IP address to the container. The traffic of the container interface will be routed through the interface of the host.

In the ADD command of the PTP plugin, we have the following sequence of events:

```go
// run the IPAM plugin and get back the config to apply
r, err := ipam.ExecAdd(conf.IPAM.Type, args.StdinData)
```

IPAM (IP Address Management) loads the `host-local` plugin. \[7\]

Host-local IPAM allocates IPv4 and IPv6 addresses out of a specified address range. Optionally, it can include a DNS configuration from a resolv.conf file on the host. It allocates ip addresses out of a set of address ranges and it stores the state locally on the host filesystem, therefore ensuring uniqueness of IP addresses on a single host.

After allocating the IP via IPAM host-local, ptp enables IP forwarding for the IP version and calls:

1. setupContainerVeth

```go
hostVeth, contVeth0, err := ip.SetupVeth(ifName, mtu, "", hostNS)
...
contVeth, err := net.InterfaceByName(ifName)

// clean default route and add the local routing to the container in the ns

for _, r := range []netlink.Route{
    {
      LinkIndex: contVeth.Index,
      Dst: &net.IPNet{
        IP:   ipc.Gateway,
        Mask: net.CIDRMask(addrBits, addrBits),
      },
      Scope: netlink.SCOPE_LINK,
      Src:   ipc.Address.IP,
    },
    {
      LinkIndex: contVeth.Index,
      Dst: &net.IPNet{
        IP:   ipc.Address.IP.Mask(ipc.Address.Mask),
        Mask: ipc.Address.Mask,
      },
      Scope: netlink.SCOPE_UNIVERSE,
      Gw:    ipc.Gateway,
      Src:   ipc.Address.IP,
    },
  } {
    if err := netlink.RouteAdd(&r); err != nil {
      return fmt.Errorf("failed to add route %v: %v", r, err)
    }
  }
}
```

2. setupHostVeth, to set the address on the host side of the veth pair:

```go
veth, err := netlink.LinkByName(vethName)
ipn := &net.IPNet{
  IP:   ipc.Gateway,
  Mask: net.CIDRMask(maskLen, maskLen),
}
addr := &netlink.Addr{IPNet: ipn, Label: ""}
if err = netlink.AddrAdd(veth, addr); err != nil {
  return fmt.Errorf("failed to add IP addr (%#v) to veth: %v", ipn, err)
}
...
ipn = &net.IPNet{
  IP:   ipc.Address.IP,
  Mask: net.CIDRMask(maskLen, maskLen),
}
if err = ip.AddHostRoute(ipn, nil, veth); err != nil && !os.IsExist(err)...
```

3. dnsConfSet, to overwrite the DNS settings

#### Portmap

This is a post-setup plugin that establishes port forwarding - using iptables, from the host’s network interface(s) to a pod’s network interface.

It is intended to be used as a chained CNI plugin, and determines the container IP from the previous result. If the result includes an IPv6 address, it will also be configured. (IPTables will not forward cross-family).

### Containerd CRI and CNI

The network plugin is now set up in the container runtime via the CRI, so the ADD/DELETE happens when a new container is brought to life or killed.

In the official architecture diagram of containerd, you can see the CNI as part of this process. The configuration and binaries are mounted by the CNI and must exist on the same node.

{{ <site.figure src="images/containerd.png" alt="Diagram of the kubelet, the CRI plugin, containerd and CNI" caption="Where CNI fits between the kubelet, the CRI plugin and containerd" light={true} /> }}

With dockershim, this responsibility used to sit in the kubelet. That’s no longer true, with the deprecation of dockershim and the remote CRI configuration.

### Debugging with CNITool

To finish, let’s use cnitool \[8\] to debug the CNI configuration. In this example, a new network namespace `nstest` is created, and we add kindnet to the namespace.

```text
root@kind-worker2:/# cnitool
cnitool: Add, check, or remove network interfaces from a network namespace
  cnitool add   <net> <netns>
  cnitool check <net> <netns>
  cnitool del   <net> <netns>
root@kind-worker2:/# ip netns add nstest
root@kind-worker2:/# ls /var/run/netns/
cni-5e28f5d1-3a6d-9f79-8708-da18aff121c3  cni-d58e75e1-060b-4476-aa3e-89c3d2c00742  nstest
root@kind-worker2:/# CNI_PATH=/opt/cni/bin cnitool add kindnet /var/run/netns/nstest
{
    "cniVersion": "0.3.1",
    "interfaces": [
        {
            "name": "veth93960e3a",
            "mac": "b2:d7:0a:52:e5:b7"
        },
        {
            "name": "eth0",
            "mac": "0e:83:a9:f9:5d:2c",
            "sandbox": "/var/run/netns/nstest"
        }
    ],
    "ips": [
        {
            "version": "4",
            "interface": 1,
            "address": "10.244.1.7/24",
            "gateway": "10.244.1.1"
        }
    ],
    "routes": [
        {
            "dst": "0.0.0.0/0"
        }
    ],
    "dns": {}
```

As noted in the example, a new veth was created with the proper routing. We can test a traceroute to a `kind-worker` container from `nstest` with something like:

```text
root@kind-worker2:/# ip netns exec nstest traceroute 10.244.2.2
traceroute to 10.244.2.2 (10.244.2.2), 30 hops max, 60 byte packets
 1  10.244.1.1 (10.244.1.1)  0.025 ms  0.006 ms *
 2  kind-worker.kind (172.18.0.3)  0.045 ms  0.019 ms *
 3  10.244.2.2 (10.244.2.2)  0.027 ms * *

root@kind-worker:/# tshark -i veth8dae5680  # from a regular ping
25 12.362370462   10.244.1.7 ? 10.244.2.2   ICMP 98 Echo (ping) request  id=0x576e, seq=5/1280, ttl=62
26 12.362400792   10.244.2.2 ? 10.244.1.7   ICMP 98 Echo (ping) reply    id=0x576e, seq=5/1280, ttl=64 (request in 25)
```

## References

\[1\] [https://man7.org/linux/man-pages/man8/ip-netns.8.html](https://man7.org/linux/man-pages/man8/ip-netns.8.html)

\[2\] [https://www.cni.dev/](https://www.cni.dev/)

\[3\] [https://kind.sigs.k8s.io/](https://kind.sigs.k8s.io/)

\[4\] [https://blog.scottlowe.org/2013/09/04/introducing-linux-network-namespaces/](https://blog.scottlowe.org/2013/09/04/introducing-linux-network-namespaces/)

\[5\] [https://github.com/kristenjacobs/container-networking/tree/master/1-network-namespace](https://github.com/kristenjacobs/container-networking/tree/master/1-network-namespace)

\[6\] [https://www.cni.dev/plugins/current/main/ptp/](https://www.cni.dev/plugins/current/main/ptp/)

\[7\] [https://www.cni.dev/plugins/current/ipam/host-local/](https://www.cni.dev/plugins/current/ipam/host-local/)

\[8\] [https://www.cni.dev/docs/cnitool/](https://www.cni.dev/docs/cnitool/)

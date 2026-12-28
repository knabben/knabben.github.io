+++
title = "An application kernel for your containers"
description = "A hands-on lab: run the same container on runc and on gVisor's runsc, and see which kernel answers."
date = 2026-12-28
draft = true

[taxonomies]
series = ["Scaling Agents on Kubernetes"]
+++

## Introduction

AI is moving on from individual tasks to groups of agents that work together and run continuously. They call tools and execute code that is a black box to whoever runs the platform, so each agent needs its own sandbox.

A regular container shares the host kernel, which leaves untrusted code [one system call away](https://gvisor.dev/docs/architecture_guide/intro/) from compromising the host. A virtual machine has its own kernel, but it has to boot it and reserve resources for it.

[gVisor](https://gvisor.dev/docs/) takes a third path. It's an application kernel, written in Go, that runs in userspace like any other program. Its main part, the **Sentry**, answers the container's system calls itself and never passes them through to the host kernel. You get many of the security benefits of a VM, with a fast start and a small footprint. The price is slower system calls, and some applications won't run on it.

The steps below run an example workload on gVisor, in WSL2 on a Windows machine.

## Steps to test gVisor

### Verify Kernel cgroups

Ensure the kernel is up to date and has cgroups v2. For this example `docker` must be installed as must `kind`. 

{{ <site.figure src="images/01-check-host.gif" alt="Terminal showing the kernel version, the cgroup filesystem type and the runsc version of the host" /> }}

### Register runsc with Docker

```
sudo runsc install
sudo runsc install --runtime runsc-debug -- --debug --debug-log=/tmp/runsc/ --strace
sudo systemctl restart docker
docker info | grep -i runtimes # expect runc runsc runsc-debug
```

Docker must contain a runsc runtime entry.

```
❯ cat /etc/docker/daemon.json
{
    "runtimes": {
        "runsc": {
            "path": "/usr/bin/runsc"
        },
        "runsc-debug": {
            "path": "/usr/bin/runsc",
            "runtimeArgs": [
                "--debug",
                "--debug-log=/tmp/runsc/",
                "--strace"
            ]
        },
        "runsc-kvm": {
            "path": "/usr/bin/runsc",
            "runtimeArgs": [
                "--platform=kvm"
            ]
        }
    }
}
```

### Check runtimes with Docker

The runc container prints the WSL kernel (for example `6.18.x-microsoft-standard-WSL2`). The runsc one prints `4.19.0-gvisor`: that is the Sentry, a Linux-compatible kernel written in Go, answering the syscalls. Its mounts show none on / type overlay and its network comes from gVisor’s own netstack.

{{ <site.figure src="images/02-two-kernels.gif" alt="Terminal showing different kernel versions on docker" /> }}

### Host processes isolation

On the host you see `runsc-sandbox` (process name `gvisor_sentry`) and `runsc-gofer`; you do not see sleep running locally. 

Inside the runsc container, sleep is PID 1. The `Sentry` runs the app’s kernel, the `Gofer` is the only piece that touches host files, and both run under a tight `seccomp` filter.

{{ <site.figure src="images/03-host-inside.gif" alt="Terminal showing processes inside the host" /> }}

### Syscall interception

You get lines like `sh E write(0x1 /tmp/x, ... "hi\n", 0x3)`. The host kernel did not saw it, but Sentry handled. 

{{ <site.figure src="images/04-syscalls.gif" alt="Sentry syscalls handling" /> }}

### Checkpoint and restore

A small shell loop counts up once a second, and the count lives only in the container's memory. `runsc checkpoint` saves the running container to the files in `img` and stops it. `runsc restore` then starts a new container, `counter2`, from those files. The count carries on from where it stopped instead of going back to 1.

This demo calls `runsc` directly, without Docker, and it needs `sudo` because restore doesn't work in rootless mode.

{{ <site.figure src="images/05-checkpoint-restore.gif" alt="Terminal showing a counter saved with runsc checkpoint and continued with runsc restore" /> }}

### Optional: systrap and KVM

gVisor has more than one way to intercept system calls, and it calls them [platforms](https://gvisor.dev/docs/architecture_guide/platforms/). The default is systrap. The `runsc-kvm` runtime in `daemon.json` uses KVM instead, and needs `/dev/kvm` on the host.

`dd` with a block size of one byte makes two system calls for every byte, so it measures little else:

```bash
docker run --rm --runtime=runsc-kvm alpine dd if=/dev/zero of=/dev/null bs=1 count=500000
```

| Runtime | Time for 500,000 bytes |
|---|---|
| `runc` | 0.28 s |
| `runsc` (systrap) | 9.78 s |
| `runsc-kvm` | 1.32 s |

This is one run of a worst case, not a benchmark: most programs do more than call the kernel. KVM was about seven times faster than systrap here, even inside WSL2. The gVisor docs say systrap is often the better choice inside a VM, so test it on your own machine.

{{ <site.figure src="images/06-platforms.gif" alt="Terminal showing the same dd command on runc, runsc and runsc-kvm, with the time each one takes" /> }}

## Sources

**gVisor**

- [What is gVisor?](https://gvisor.dev/docs/)
- [Introduction to gVisor security](https://gvisor.dev/docs/architecture_guide/intro/)
- [Security model](https://gvisor.dev/docs/architecture_guide/security/)
- [gVisor security basics, part 1](https://gvisor.dev/blog/2019/11/18/gvisor-security-basics-part-1/)
- [Docker quick start](https://gvisor.dev/docs/user_guide/quick_start/docker/)
- [Open-sourcing gVisor, a sandboxed container runtime](https://cloud.google.com/blog/products/identity-security/open-sourcing-gvisor-a-sandboxed-container-runtime)
- [How gVisor protects Google Cloud services from CVE-2020-14386](https://cloud.google.com/blog/products/containers-kubernetes/how-gvisor-protects-google-cloud-services-from-cve-2020-14386)

**Agents on Kubernetes**

- [Running Agents on Kubernetes with Agent Sandbox](https://kubernetes.io/blog/2026/03/20/running-agents-on-kubernetes-with-agent-sandbox)
- [Agent Sandbox: gVisor isolation](https://agent-sandbox.sigs.k8s.io/docs/use-cases/gvisor-isolation/)
- [Unleashing autonomous AI agents: why Kubernetes needs a new standard for agent execution](https://opensource.googleblog.com/2025/11/unleashing-autonomous-ai-agents-why-kubernetes-needs-a-new-standard-for-agent-execution.html)
- [Sandboxing untrusted AI agents at scale](https://opensource.googleblog.com/2026/11/sandboxing-untrusted-ai-agents-at-scale.html)
- [Evolving Kubernetes for agentic workloads](https://github.com/cncf/maintainer-summit/discussions/126), a CNCF Maintainer Summit discussion opened by Dawn Chen. Antonio Ojea's notes on networking for agents grew out of it.
- [agents.net](https://github.com/aojea/agents.net), Antonio Ojea's prototype of a Kubernetes network driver for agent sandboxes

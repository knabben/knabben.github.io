+++
title = "Embracing Vibe Ops: AI-Driven Troubleshooting for ClusterAPI"
description = "Observatio, an open-source platform for monitoring and troubleshooting ClusterAPI clusters."
date = 2025-08-12
aliases = ["/2025/0812/"]

[taxonomies]
tags = ["ai", "cluster-api", "kubernetes"]
series = ["Cluster API"]

[extra]
migrated_from = "https://knabben.github.io/old-site/2025/0812/"
featured = true   # shown on the home page
+++
ClusterAPI (CAPI) plays a vital role in managing Kubernetes clusters in today’s fast-paced cloud-native landscape. As their infrastructure grows, however, organizations often face significant challenges when debugging and troubleshooting those clusters. This complexity can limit the consistency and reliability of Kubernetes operations, and it highlights the need for clear strategies and advanced tooling in production environments.

This post addresses Day 2 hurdles by introducing “Observatio”, an open-source monitoring platform built for ClusterAPI-based scenarios. Observatio changes how Kubernetes clusters are assessed through a data aggregation and gathering platform and a dedicated MCP server backed by an LLM and integrated AI agents. Together they provide advanced analytical insights and enable DevOps teams to apply consistent troubleshooting and easy remediation across distributed CAPI clusters.

The project focuses on monitoring Kubernetes clusters managed by [ClusterAPI](https://cluster-api.sigs.k8s.io/), providing tools to improve visibility and efficiency. By collecting and consolidating data from diverse sources, it offers comprehensive insights into cluster performance and health. Its dashboards and real-time visualization help users quickly identify and address issues, which improves operational reliability and reduces downtime. The result is that organizations can keep their clusters working well, streamline troubleshooting and manage their cloud-native environments with confidence.

<figure class="site-figure site-layers">
<ol>
<li class="site-layer"><p>User interface</p><ul><li><strong>Web browser</strong><em>→ Frontend, Backend</em></li></ul></li>
<li class="site-layer"><p>Frontend · TypeScript, port 3000</p><ul><li><strong>Dashboard</strong><span>Real-time visualization</span></li><li><strong>Troubleshooting</strong><span>Interactive tools</span></li><li><strong>Analytics</strong><span>Performance insights</span></li><li><strong>WebSocket client</strong><em>→ Backend, in real time</em></li></ul></li>
<li class="site-layer"><p>Backend · Go 1.23.1, port 8080</p><ul><li><strong>WebSocket server</strong><span>Real-time communication</span><em>→ Cluster API core</em></li><li><strong>Data aggregator</strong><span>Multi-source collector</span><em>→ Management plane, Provider interface, Workload clusters</em></li><li><strong>API gateway</strong><span>Request handler</span><em>→ Workload clusters</em></li><li><strong>AI troubleshooting engine</strong><em>→ Data storage and processing</em></li></ul></li>
<li class="site-layer"><p>Cluster API abstraction</p><ul><li><strong>Cluster API core</strong><span>Declarative APIs</span><em>→ Cloud providers</em></li><li><strong>Management plane</strong><span>Lifecycle controllers</span><em>→ On-premises</em></li><li><strong>Provider interface</strong><span>Extensible framework</span><em>→ Monitoring stack, Network layer</em></li><li><strong>Workload clusters</strong><span>Managed resources</span><em>→ Storage layer, External APIs</em></li></ul></li>
<li class="site-layer"><p>Infrastructure and platform</p><ul><li><strong>Cloud providers</strong><span>AWS, Azure, GCP</span></li><li><strong>On-premises</strong><span>vSphere, bare metal</span></li><li><strong>Monitoring stack</strong><span>Metrics, logs, events</span></li><li><strong>Network layer</strong><span>CNI, load balancers</span></li><li><strong>Storage layer</strong><span>CSI, persistent volumes</span></li><li><strong>External APIs</strong><span>K8s API, cloud APIs</span></li></ul></li>
<li class="site-layer"><p>Data storage and processing</p><ul><li><strong>Time series DB</strong></li><li><strong>Event store</strong></li><li><strong>Cache layer</strong></li><li><strong>Config store</strong></li><li><strong>Alert rules</strong></li></ul></li>
<li class="site-layer"><p>Development and deployment</p><ul><li><strong>Makefile</strong></li><li><strong>Go modules</strong></li><li><strong>pnpm</strong></li><li><strong>Unit tests</strong></li><li><strong>Integration</strong></li></ul></li>
</ol>
<figcaption>Observatio architecture. Arrows name the parts each component talks to.</figcaption>
</figure>

## The Cluster Dashboard

### Health Status

{{ <site.figure src="images/health.png" alt="Observatio cluster health dashboard" caption="The cluster health screen" /> }}

The cluster health screen is a centralized dashboard for monitoring the operational status of your entire vSphere Cluster API environment, presenting both quantitative metrics and visual health indicators at a glance. This view is crucial for vSphere administrators because it aggregates health data across multiple layers, from cluster-level availability down to individual machine lifecycle states. The accompanying circular visualization gives an intuitive radial representation where each ring corresponds to a different infrastructure layer, with green segments for healthy components and red segments for problematic areas that need immediate attention.

For vSphere environments, this health summary is particularly valuable during troubleshooting. It allows operators to quickly tell whether issues are isolated to specific machine provisioning problems (potentially vSphere resource constraints) or represent broader cluster-wide failures. Those might point to management plane issues, networking problems, or underlying vSphere infrastructure degradation affecting multiple workload clusters at once.

### ClusterAPI Topology

{{ <site.figure src="images/topology.png" alt="Observatio topology view of management and workload clusters" caption="The topology screen" /> }}

The topology screen provides a comprehensive visual representation of your vSphere-based Cluster API infrastructure, displaying the hierarchical relationships between management and workload clusters as interconnected nodes. For vSphere monitoring, this view is particularly valuable because it shows the real-time status and dependencies between cluster components, from the top-level management cluster down to individual machine deployments and their underlying vSphere virtual machines. The color-coded boxes (blue for infrastructure components, orange for control plane elements, green for worker nodes, and teal for deployments) allow administrators to quickly identify the health and operational state of each component, making it easier to trace issues from the Kubernetes layer down to the vSphere infrastructure.

This visualization is essential for debugging scenarios where problems might cascade through the stack. For instance, if a vSphere datastore issue affects specific machines, you can immediately see which workload clusters and applications are impacted by following the lines between the affected infrastructure components and their dependent resources.

## Intelligent Troubleshooter

### Scenario - Machine Bootstrap Failure Investigation

**Problem**: A Kubernetes operator notices that a worker node machine *nx2-workload-md-0-dtphw-s2vbx-bl7gc* has been stuck in a failing state for 25 minutes and is unable to join the cluster. The machine shows a red error indicator and multiple failed conditions, but the root cause is unclear from basic cluster monitoring.

**Available information**: The operator has access to the machine’s object status conditions, which reveal a cascade of failure states, including:

- “Ready” (failed)
- “WaitingForControlPlaneAvailable” (with message “0 of 2 completed”)
- “BootstrapReady” (failed)
- “InfrastructureReady” (failed)
- “WaitingForNodeRef” (failed)

All conditions show the same timestamp, indicating they occurred simultaneously during the bootstrap process.

**AI troubleshooting integration**: The dashboard’s AI troubleshooting feature analyzes these interconnected failure conditions and provides a diagnosis. It identifies that the primary issue stems from the control plane not being fully available (“0 of 2 completed” message), which prevents the worker node from completing its bootstrap sequence.

{{ <site.figure src="images/debug-ai.gif" alt="Animation of the AI troubleshooter explaining a failing machine" caption="The AI troubleshooter explaining why the machine fails to join" /> }}

The AI assistant explains that the machine deployment is waiting for at least 2 control plane nodes to be ready before proceeding, suggesting that this is a control plane scaling issue rather than a problem specific to the worker node. This automated analysis helps the operator quickly move from investigating worker nodes to examining control plane availability and scaling configurations, significantly reducing mean time to resolution in complex vSphere Cluster API environments.

## Running the project

Visit the repository: [https://github.com/knabben/observatio](https://github.com/knabben/observatio)

## Building and Running

### Prerequisites

- Go 1.23.1
- Node.js and pnpm
- Linux and Make

## Production

Ensure your management cluster is accessible via `${HOME}/.kube/config`, compile the bundled frontend into the Go binary, and run the server.

```bash
make build && ./output/observatio serve
```

Both the API and the frontend are accessible on TCP port 8080.

## Development

### Backend Setup

1. Install backend dependencies:
   ```bash
   cd webserver
   go mod tidy
   ```
2. Build the backend webserver job:
   ```bash
   make run-backend what=serve
   ```
3. Run unit tests:
   ```bash
   make run-tests-backend
   ```

The backend server will start and listen for WebSocket connections. By default, it runs on port 8080.

### Frontend Setup

1. Install frontend dependencies:
   ```bash
   cd front
   pnpm install
   ```
2. Run the development server:
   ```bash
   make run-frontend
   ```
3. Run tests for the frontend:
   ```bash
   make run-tests-frontend
   ```

The frontend development server will start and be available at http://localhost:3000.

### Observatio on the Cloud Native Santa Catarina (pt-br)

{{ <site.youtube id="opS_BNPL4TI" title="Observatio talk at Cloud Native Santa Catarina, in Portuguese" /> }}

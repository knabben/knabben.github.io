+++
title = "Seeing inside a cluster: traces, metrics, logs and chaos"
description = "Trace a Pod start with OpenTelemetry, collect metrics and logs, then test a controller with chaos and pprof."
date = 2024-06-13

[taxonomies]
tags = ["kubernetes", "observability", "opentelemetry", "prometheus", "troubleshooting"]
series = ["Kubernetes Under the Hood"]
+++

Once a cluster is in production, the question changes from "does it work?" to "how do I know when it doesn't, and why?". In this post, I set up OpenTelemetry in a cluster, trace the API server, kubelet and containerd, collect metrics with Prometheus (including vCenter), offload logs with Fluent Bit, and then use those signals to test a controller: a performance test, a chaos experiment with Chaos Mesh, and a pprof profile that finds where the time goes.

## Observability

Coined in 1960 by R.E. Kalman in his paper “On the General Theory of Control Systems,” the term observability is defined in control theory as the measure of how well a system's internal states are inferred from knowledge of its external outputs. The idea was used across the industry and applied over decades. For those wondering, the Simple Network Management Protocol RFCs (3411-3418) were published in 2002.

Observability can help the operator understand an inner system from the outside, providing more tools and capabilities for troubleshooting problems in the observed system. It can answer questions like, what is the average request time for the service? Or, what was the maximum CPU usage for the server at the timeout? Given the absurd quantity of data extracted from these systems, the human factor (the observer) is crucial for modern systems, allied with robust and integrated tools. Sridharan, in the  Distributed System Observability report, enumerates a few characteristics and facts related to the telemetry of modern distributed systems:

- *Every complex system is never fully healthy*.
- *\*Distributed systems are pathologically unpredictable.\**
- *\*It’s impossible to predict the myriad states of partial failure various parts of the system might end up in.\**
- *\*Failure must be embraced at every phase, from system design to implementation, testing, deployment, and operation.\**
- *\*Ease of debugging is a cornerstone for the maintenance and evolution of robust systems.\**

An anti-pattern from developer's teams is to follow up only in the initial phases of a distributed system, adding unit tests, linters, and UX tests in the CI, ignoring it will run in production, and hoping someone will take care of the rest. Looking at the operation prism, the following steps can be deploying this code on a staging environment, executing more integration tests, reviewing feature flags, and, when graduating the system to production, noticing the critical parts of the system throughout observability and alerting. Complexity is costly.

This infrastructure and application code emit “signals” describing the system's measurable state and activities over time; in the observability industry, they are known as “three pillars”: *traces*, *metrics*, and *logs*. A fourth one, profiling, is being researched. Telemetry is the signals (data) and behaviors extracted from these systems. Instrumentation in this context enables the emitting of telemetry data from a system. This post focuses solely on the OpenTelemetry CNCF project as an observability framework for modern systems.

### OpenTelemetry

This framework is a collection of APIs, SDK, tools, and specifications used to instrument, generate, collect, and deal with telemetry data. It is the second biggest project from CNCF and is in incubating status at the time of writing. The project was born as a merge of OpenTracing and OpenCensus, with logs added later to the specification. The goal is to avoid vendor lock-in and have a standardized API and loosely coupled surface for telemetry management.

The project is divided into the API. This user-facing library is decoupled from the one that generates the telemetry data. The API is distributed for multiple programming languages in public interfaces and can be imported into the customer's third-party libraries and applications. The SDK is the actual implementation of the API provided by the project; the SDK is installed and managed within the user application. If the SDK is not configured and only the API is imported, no telemetry data (no-op) is produced.

Installing these libraries in the application and enabling the gathering of telemetry data is made through instrumenting the code and be achieved with a code-based solution via API and SDK installation available for a significant list of programming languages and zero-code solutions, also known as auto-instrumentation; this procedure is made through eBPF programs, monkey patching, and runtime hooks depending in the language and it’s used to provide transparent instrumentation for code without actual changes in the code.

The second part of the pipeline is to export and save the telemetry data externally. Since all the signals send data in different formats, a collector must exist to receive, process, and export this data in a normalized format in the data store. The collector project provides a pluggable vendor-agnostic procedure to receive, containing a set of *receivers* to collect the data, process - *processors* are optional data transformers, and export via *exporters* from different formats using the OTLP and other known protocols.

{% <devlab.diagram id="otel-pipeline" label="OpenTelemetry pipeline" description="Services, Kubernetes components and infrastructure send telemetry to the collector, which exports metrics, traces and logs to their backends"> %}
flowchart LR
  svc[Microservices] -->|OTLP| col[OpenTelemetry Collector<br/>receivers · processors · exporters]
  k8s[Kubernetes components] -->|OTLP| col
  infra[Infrastructure<br/>e.g. vCenter receiver] --> col
  third[3rd-party services] -->|OTLP| col
  col -->|metrics| tsdb[(Prometheus)]
  col -->|traces| tdb[(Jaeger)]
  col -->|logs| logs[(Log backend)]
{% </devlab.diagram> %}

The recommended way to install the collector and initialize the OpenTelemetry pipeline in the cluster is using the Kubernetes Operator. For this experiment, the Jeager is also installed by its operator for tracing collection:

```bash
# Install cert-manager
CM_VERSION=v1.15.0
CM_URL=https://github.com/cert-manager/cert-manager/releases/download/${CM_VERSION}/cert-manager.yaml
kubectl apply -f ${CM_URL}
# Install Open-Telemetry operator
OTEL_VERSION=latest
OTEL_URL=https://github.com/open-telemetry/opentelemetry-operator/releases/${OTEL_VERSION}/download/opentelemetry-operator.yaml
kubectl apply -f ${OTEL_URL}
# Install Jaeger
JAEGER_VERSION=v1.57.0
JAEGER_URL=https://github.com/jaegertracing/jaeger-operator/releases/download/${JAEGER_VERSION}/
kubectl create namespace observability || true
kubectl create -n observability -f ${JAEGER_URL}jaeger-operator.yaml
kubectl create -n observability -f simplest.yaml

# Create the OpenTelemetry Collector
$ kubectl apply -f - <<EOF
apiVersion: opentelemetry.io/v1alpha1
kind: OpenTelemetryCollector
metadata:
  name: simplest
spec:
  config: |
    receivers:
      otlp:
        protocols:
          grpc:
            endpoint: 0.0.0.0:4317
          http:
            endpoint: 0.0.0.0:4318
    processors:
      probabilistic_sampler:
        sampling_percentage: 50
      batch:
        timeout: 100ms
    exporters:
      otlp/jaeger:
        endpoint: simplest-collector.observability.svc.cluster.local:4317
        tls:
          insecure: true
    service:
      pipelines:
        traces:
          receivers: [otlp]
          processors: [probabilistic_sampler, batch]
          exporters: [otlp/jaeger]
EOF
```

### Tracing Kubernetes

Observability relies on traces as a fundamental component, enabling the operator to track the exact path a request takes into the application. These observability points are typically defined by events. This record of the request can contain multiple metadata attached to it, enriching the context provided to this event. The small tracing unit is the span (or trace span); it can be a root span or nested from the root, defining a hierarchy of spans and creating a parent-child relationship. When these spans move context across different systems and export these telemetry data, we call it distributed tracing, and in the OpenTelemetry project, this happens through context propagation. The span can contain custom attributes, but most importantly, a Trace ID that identifies this span hierarchy generated for the root span and propagated to its children, Trace Span, a unique identifier for the span, and lifetime attributes like a timestamp of the creation and the duration of the span.

Since v1.27, Kubernetes can produce tracing telemetry using the OpenTelemetry Protocol and a gRPC exporter; this section covers an example of enabling instrumentation on Kubernetes components using the OpenTelemetry machinery using the Otel Collector setup previously, the API server can be configured to send metrics to the collector through the Otel OTLP receiver listening on port 4137, spans are collected from the receiver and send to the Jaeger process by the exporter. For this, the following flag must be enabled in the */etc/kubernetes/manifests/kube-apiserver.yaml* file, before the modification, ensure a few points. The newly created *otel* folder is mounted as a volume in the API server specification. The functionality has been in Beta state since v1.27, but make sure the feature gate is already enabled, and last, ensure the host can resolve the DNS from *svc.cluster.local,* so then it’s possible to use the service DNS register from the Node:

```yaml
# Save to /etc/kubernetes/otel/kube-apiserver.yaml
apiVersion: apiserver.config.k8s.io/v1beta1
kind: TracingConfiguration
endpoint: otel-collector.default.svc.cluster.local:4317
samplingRatePerMillion: 1000000
---
# Edit the manifest /etc/kubernetes/manifests/kube-apiserver.yaml
apiVersion: v1
kind: Pod
metadata:
  name: kube-apiserver
  namespace: kube-system
spec:
  containers:
  - command:
    - kube-apiserver
    …
    - --tracing-config-file=/etc/kubernetes/otel/kube-apiserver.yaml
    - -v=4
```

The [API server post](@/blog/inside-the-api-server/index.md) explains how the API server handles a request. To finalize this section, enable trace telemetry for containerd and kubelet trace. This gives powerful functionality to debug and trace the Pod lifecycle across the distributed stack. Using CluterAPI, it is customary to apply modifications via the runtime extension or JSON Patches on your node to change these configurations.

```yaml
# For Kubelet change the /var/lib/kubelet/config.yaml
kind: KubeletConfiguration
…
featureGates:
  KubeletTracing: true
tracing:
  endpoint: otel-collector.default.svc.cluster.local:4317
  samplingRatePerMillion: 1000000
```

```toml
# For containerd, edit /etc/containerd/config.toml
[plugins."io.containerd.grpc.v1.cri".containerd.runtimes.runc]
  runtime_type = "io.containerd.runc.v2"
  base_runtime_spec = "/etc/containerd/cri-base.json"
  [plugins."io.containerd.grpc.v1.cri".containerd.runtimes.runc.options]
    SystemdCgroup = true
[plugins."io.containerd.tracing.processor.v1.otlp"]
    endpoint = "otel-collector.default.svc.cluster.local:4317"
    protocol = "grpc"
    insecure = true
```

In this example, a new Pod is created; the root span is from Kubelet calling the RuntimeService/RunPodService gRPC on containerd via the Container Runtime Interface. The event contains metadata about the sandbox ID, and it’s easy to observe that the call took around 410.6ms to create a Pod in the node, and 99% of this call was spent on containerd. Increasing the number of spans and attributes makes it easier to pinpoint the exact source of the issue. The [first post](@/blog/what-happens-when-a-pod-starts/index.md) in this series explains the runtime path.

{{ <site.figure src="images/trace-runpodsandbox.png" alt="Jaeger trace of kubelet calling RunPodSandbox on containerd, taking about 409 ms" /> }}

### Metrics

This signal gives quantitative information about the system state, and it’s probably (within logs) the oldest and most common type of telemetry gathered in the observability realm, serving as a good and quick Service Level Indicator (SLI) for debugging, alerting, and performance analysis. The metric holds a name, a data point value in time, and dimensions (tags), and the moment a metric is gathered, it is known as a metric event. Multiple instruments exist for these events, like counters, gauges, and histograms, making it possible to summarize and visualize different perspectives of the data. Telemetry signals are utilized in IT and other industries, such as medicine, where instruments like modular monitors are employed to assess patients' vital signs in hospital ICUs.

Prometheus, a CNCF project launched on SoundCloud in 2012, can collect telemetry metric signals and store them as time series data in a multidimensional format. Its unique query language, PromQL, enables the construction of complex and dynamic queries with aggregation capabilities. Grafana is another open-source project for analytics and interactive graphic visualization of the data, having a complete integration with Prometheus as a backend first released in 2014 by Torkel  Ödegaard. The installation of both projects is outside the scope of this post; links for the official page, including installation instructions, can be found in the Reference Material section.

Regarding metrics, the Kubernetes project provides it for all system components in the Prometheus format only. This data usually exists on the /metrics endpoint of the control and data plane components. The other API is the Metrics API on k8s.io/metrics group, offering a basic set of metrics to support tools like kubectl top and the *HorizontalPodAutoscaler* and *VerticalPodAutoscaler*. A few critical pieces of the metrics pipeline on Kubernetes are the *cAdvisor*, an old daemon responsible for collecting, aggregating, and exposing container metrics in Kubelet, *metrics-server*, which is a cluster addon component accountable for collecting Kubelet telemetry for aggregation in the Metrics API endpoint. It is necessary to cite KEP 2371 CRI Pod Container stats to collect telemetry from the CRI instead of the cAdvisor decoupling this responsibility from the Kubelet source code. The API Server proxies the request to Kubelet endpoints to access the node’s metrics endpoint that can, for example, be used as a Prometheus service discovery endpoint:

```bash
$ kubectl get --raw "/api/v1/nodes/<node-name>/proxy/metrics"
…
# HELP kubelet_containers_per_pod_count [ALPHA] The number of containers per pod.
# TYPE kubelet_containers_per_pod_count histogram
kubelet_containers_per_pod_count_bucket{le="1"} 10
kubelet_containers_per_pod_count_bucket{le="2"} 13
kubelet_containers_per_pod_count_bucket{le="4"} 14
kubelet_containers_per_pod_count_bucket{le="8"} 14
kubelet_containers_per_pod_count_bucket{le="16"} 14
kubelet_containers_per_pod_count_bucket{le="+Inf"} 14
```

The Collector “contrib” project separates all external components (receives, exporters, etc.), while the default *Collector* project installed by the Operator only contains the core components. *Contrib* is released at a different pace, and OCI images differ since they include custom components. The *vCenter Receiver* is one of them and allows scraping the vCenter API for metrics; the following example exports it to Prometheus in the /metrics endpoints listening on port TCP 8889.

```yaml
    receivers:
      vcenter:
        username: readonlyuser@vsphere.local
        password: <password>
        endpoint: https://<vcenter-api>
        collection_interval: 1m
        tls:
          insecure: true
    exporters:
      prometheus:
        endpoint: "0.0.0.0:8889"
        send_timestamps: true
        metric_expiration: 180m
        enable_open_metrics: true
        add_metric_suffixes: false
    service:
      pipelines:
        metrics:
          receivers: [vcenter]
          processors: []
          exporters: [prometheus]
```

{{ <site.figure src="images/vcenter-vm-count.png" alt="Prometheus graph of the average number of powered-on vSphere VMs over 30 minutes" /> }}

The screenshot above shows an example of a simple PromQL aggregating the average number of virtual machines on vSphere during a determined period directly from the Prometheus dashboard. Prometheus also offers Alerting capabilities. These alerts can be triggered based on metrics thresholds and integrated with real-time message systems to easy on-call duties from operators.

### Offloading Logs

Logs allow the recording of event information in a qualitative form, allowing flexible storage of the metadata related to the record. The trade-off is a higher latency compared to other signals. Logs contain timestamps, texts, and metadata, then structured (recommended) or unstructured. A fundamental historical concept is the severity level. Using Error, Warning, Info, and Debug, they can define the record's importance. The infrastructure from events, systems, access, servers, and end-user applications generates log records. Correlation is feasible with the rest of the observability signals, giving strong support for the operator to find issues easily; this procedure can be made via the time of execution on different signals or via the execution context, including the TraceID information as a log record metadata. The more coupled the signals, the easier it is to correlate them.

Kubernetes permits system components to log and record events happening in the cluster. Each component allows the log verbosity level to be configured by the *klog* library settings. There’s a structure logging migration ongoing refactoring enabling the addition of key=value metadata in the log line to enhance context. For the workload, Kubelet is responsible for log rotation on the containers, and it holds the logs locally until they are evicted from the node. This means after a pre-defined size ( containerLogMaxSize and containerLogMaxFiles), the older workload logs are cleaned from the system to keep this buffer threshold.

To avoid losing historical data, offload the logs from the system to a centralized logs solution. The CIS Benchmarks for Linux Independent enforces this policy control in the 4.2 section “ensuring rsyslog is configured to send logs to a remote log host”. Instead of using Linux daemons, new solutions for the cloud appear with the advantage of being more flexible and running on multiple operating systems. This section analyses Fluentbit, a lightweight and highly scalable CNCF graduated solution for logs (and metrics) to process and forward data, widely used in the cloud and Kubernetes clusters. Fluentbit offers integration with the OpenTelemetry collector, forwarding local records to the Collector’s Fluenbit receiver; the following example shows a Fluentbit configuration and integration with the Collector:

```bash
# Install fluent-bit with HELM, overwriting the default values.
$ helm repo add fluent https://fluent.github.io/helm-charts
$ helm upgrade --install fluent-bit \
 fluent/fluent-bit -f fluent-bit-values.yaml
```

```yaml
# fluent-bit-values.yaml
config:
  inputs: |
    [INPUT]
        Name tail
        Path /var/log/containers/*.log
        Parser docker
        Tag kube.*
        Mem_Buf_Limit 5MB
        Skip_Long_Lines On
    [INPUT]
        Name systemd
        Tag host.*
        Systemd_Filter _SYSTEMD_UNIT=kubelet.service
        Read_From_Tail On
  outputs: |
    [OUTPUT]
        Name              stdout
        Match             *
    [OUTPUT]
        Name    forward
        Host    otel-collector.default.svc.cluster.local
        Port    8006
        Match *
```

```yaml
# In the contrib Collector, enable the receiver for logs
    receivers:
      fluentforward:
        endpoint: 0.0.0.0:8006
    service:
      pipelines:
        logs:
          receivers: [fluentforward]
```

## Troubleshooting and Testing

Finding an issue in production is often a subjective skill, relying on the operator's knowledge of the system's internals, metrics, and past issues to find a solution. When a new problem arises, the operator follows similar steps to those taken with past issues if the symptoms are alike. With luck, some Knowledge Base and documentation are fomented in the end. In common sense, a few methodologies were created to map the logic of these procedures and give an initial idea of how to start the analysis, starting with two well-known methods used in Kubernetes for quite a while:

- The USE Method is generally used to identify bottlenecks in systems and infrastructure. The abbreviation stands for *Utilization*, for some time, the percentage of time the resource is busy doing work, *Saturation*, the degree to which the resource is busy doing extra work, often waiting in queue; and *Error*, the amount of errors events.
- The RED Method—This method is more commonly used for Microservice monitoring. The abbreviations are *Rate*, the number of requests per second, *Errors*, the number of failing requests, *Duration, and* the amount of time the requests take.

Another very popular mapping is the Golden Signals: *latency, or the time it takes to service the request; Traffic, a measurement of how much demand is on your system; Errors, the rate of request failure*; and *Saturation*, the measure of pressure a system is working under. To exemplify, let's check the saturation of a node disk when a disk gets filled by a file dumped into the node. The system needs to work with disk saturation or the degree to which the I/O is waiting in the queue, and the measure is taken by percentage. Anything beyond 100% is considered an anomaly signal. The measurement can be used to trigger an alarm for further analysis. At this point, the operator does not know what is causing this I/O overload on the disk. These dashboards are available in the node-exporter mixins:

The PromQL query used is:

```promql
rate(
   node_disk_io_time_weighted_seconds_total{
         device="sda"
       }[$__rate_interval]) /
     scalar(
       count(
     rate(
       node_disk_io_time_weighted_seconds_total{
         device="sda"
           }[$__rate_interval]
         )
       )
     )
```

{{ <site.figure src="images/disk-io.png" alt="Grafana chart of disk IO saturation on sda, with three spikes while a large file is written" /> }}

To enable the ClusterAPI Provider vSphere, the following flags must be enabled for both metrics, using Prometheus and profiling; in the last section of this post, we will explore the usage of Profiling to debug a running controller:

```yaml
      - --metrics-bind-addr=0.0.0.0:8080
      - --profiler-address=0.0.0.0:6060
```

The *workqueue* is a simple queue provided by *client-go* and used by the controller-runtime and the Cluster API Provider Vsphere controller. All new objects being watched by this controller are pushed to the queue, and data structure monitoring is available within other metrics for webhooks and HTTP endpoints. Here are a few of the metrics available.

- *workqueue\_work\_duration\_seconds\_bucket* is a histogram representing how long it takes to process an item from a workqueue in seconds.
- *workqueue\_queue\_duration\_seconds\_bucket* is a histogram representing the time that CAPV takes to fulfill the object from *workqueue*.
- *workqueue\_adds\_total* is the number of additions handled by the workqueue. High values correlated with long waiting periods can represent an issue on some processing side.
- *workqueue\_depth* is the size of the *workqueue* and the number of actions in it waiting to be processed.
- *\*controller\\\_runtime\\\_reconcile\\\_time\\\_seconds\\\_bucket\* length of time per reconciliation by each controller.*
- *\*controller\\\_runtime\\\_reconcile\\\_total is\* the total number of reconciliations by each controller.*

### Performance Testing

The initial test we will cover is performance or benchmarking evaluation. This test aims to measure the overall performance of the entire system, including its integrations, rather than focusing on individual parts. The goal is to simulate real-life workloads and understand how the system behaves under pressure. The test will measure the speed of resources, throughput, and latency to identify and eliminate any bottlenecks in the system. It's important to note that load testing is a necessary post-production test in modern architecture, just like any other type of testing.

To conduct a performance test, create a plan and establish thresholds within your baseline. Set the frequency of tests and automate them using a continuous integration (CI) system. Define the environment in which your tests will run continuously. If you can't test directly in the production environment, use a scenario as close as possible to it. Before proceeding, consider what you will test and identify your system's critical entry points. Also, think about how the subsystems interact with each other. Ensure you have a consistent code instrumentation at all essential points and integrations. OpenTelemetry or a service mesh provides telemetry signals without requiring changes to the application; distributed tracing is a great way to understand system interactions and how they behave under pressure. Additionally, have a dashboard or another tool for reports that can be easily shared across teams. With the report in hand, remember the goal of finding and eliminating these performance issues during continuous testing.

Many tools are available to execute these tests in practice, like *fortio* or *tsenart/vegetta*. With the client certificates, it is feasible to simulate object requests via HTTP requests to the API Server. This example demonstrates the *vSphereMachine* controller's reconcile function under multiple emulated requests. We can observe the increase in the operations per minute and the latency in processing each item in the *workqueue*. The object is not fully reconciled since fake fields are used so that higher numbers can be expected. On a baseline comparison, these values are zero if no processing occurs. Although the example is simple, metrics signals can be used to measure the base result versus performance testing executed in controllers in a standardized manner.

```promql
# Reconciliations per minute
sum by(name) (
   rate(workqueue_work_duration_seconds_count{
     job="capv", name="vspheremachine"
       }[$__rate_interval])
     )
# Success requests
sum by(controller, job)   (increase(
  controller_runtime_reconcile_total{
    job="capv", result!="error", controller="vspheremachine"
  }[$__rate_interval])
)
# Failed requests
sum by(controller, cluster) (increase(
  controller_runtime_reconcile_total{
    job="capv", result="error", controller="vspheremachine"
  }[$__rate_interval])
)
```

{{ <site.figure src="images/recon-ops.png" alt="Grafana chart of vSphereMachine reconciliations, about 105 per minute with no failures" /> }}

{{ <site.figure src="images/recon-duration.png" alt="Grafana chart of vSphereMachine reconciliation duration, around 880 ms on average" /> }}

### Chaos Testing

Chaos Engineering involves deliberately introducing errors into testing environments to observe how well an application gets along with them. Chaos engineering is a discipline that allows the introduction of controlled mistakes in a production environment to detect issues before they occur. This differs from performance testing, which focuses on assessing system performance under normal conditions.

We can create a plan similar to the performance tests from the Chaos testing principles. Construct a hypothesis based on the baseline, establish a plan, and select the environment for executing these tests. Post-production tests are challenging to conduct in production, but this must be carefully considered with a controlled impact radius. Test with real-world events such as latency, pod downtime, DNS or I/O faults, etc. If possible, continuous testing should be implemented, and at the very least, ensure that there are no regressions or significant impacts on critical components across each release.

This example uses Chaos Mesh,  another CNCF project, bringing various types of fault injection simulation for Kubernetes environments. After installation, this CR adds a 10s latency in the vCenter endpoint request in the Cluster API vSphere Provider; during this experiment, you can test the creation of a new cluster or scaling VMs, for example. We won't see the actual changes during the test since there’s no communication with vCenter about executing the operations via *govmomi*. A few questions for the report can be raised while and after executing this experiment:

- We will observe and validate the outcomes after the vCenter returns to normal.
- Is the controller reconciling the new state correctly? What are its resilience capabilities?
- Is there a reconciliation retry for the operation? How long?
- Is the controller in a CrashLoopBackOff state?

```yaml
apiVersion: chaos-mesh.org/v1alpha1
kind: NetworkChaos
metadata:
  name: vcenter-delay
  namespace: capv-system
spec:
  action: delay
  delay:
    correlation: "0"
    jitter: 0s
    latency: 10s
  direction: to
  duration: 60s
  mode: all
  externalTargets:
  - "<vsphere-ip>"
  selector:
    namespaces:
    - capv-system
```

### Profiling Golang

According to the OpenTelemetry documentation, the profile is a method for dynamically inspecting the behavior and performance of application code at runtime. Continuous profiling provides insights into resource utilization at a code level and allows the profiling data to be stored, queried, and analyzed over time and across different attributes. The project plans to add this signal in the near future.

Golang serves as an HTTP server for runtime profiling data extraction. In ClusterAPI v1.6, a new flag, diagnostic-address, was introduced to expose the *pprof* endpoint within some dynamic log-level runtime change in production. For Cluster API Provider vSphere, the flag was enabled in the configuration above in port TCP 6060.

There are different profiles: CPUs, memory, blocks, goroutines, and traces. The profiles allow you to detect and correct bottlenecks with visual and iterative mechanisms. In this example, we aim to analyze and verify the lack of communication with vCenter. Using a network trace profile in the CAPV *pprof* endpoint, we can identify the timeout call stack. These calls are unclear, so it is essential to have a fundamental understanding of the underlying system.

To collect and visualize the profiling data, it's feasible to use the CAPV endpoint via a local port-forward; Golang offers a built-in mechanism to visualize the data as well:

```bash
$ kubectl port-forward -n capv-system deploy/capv-controller-manager 6060
$ curl "http://localhost:6060/debug/pprof/trace?seconds=60" > trace.out
$ go tool trace trace.out
2024/06/13 11:24:45 Parsing trace...
2024/06/13 11:24:45 Splitting trace...
2024/06/13 11:24:45 Opening browser. Trace viewer is listening on http://127.0.0.1:42787
```

{{ <site.figure src="images/pprof-trace.png" alt="pprof call graph: 30 seconds spent in the HTTP transport dialing TLS to vCenter through the SOAP client" /> }}

## Summary

- Observability rests on traces, metrics and logs; OpenTelemetry standardizes how they are produced and collected.
- Kubernetes components can export traces over OTLP, which shows the full path of a request or a Pod start across the API server, kubelet and containerd.
- Prometheus and the OpenTelemetry Collector cover metrics, including infrastructure like vCenter, and Fluent Bit offloads logs before nodes rotate them away.
- Performance tests, chaos experiments and pprof profiles turn those signals into answers about where a controller slows down or fails.

## Further reading

- [OpenTelemetry documentation](https://opentelemetry.io/docs/)
- [Traces for Kubernetes system components](https://kubernetes.io/docs/concepts/cluster-administration/system-traces/)
- [Chaos Mesh](https://chaos-mesh.org/)
- [Profiling Go programs](https://go.dev/blog/pprof)

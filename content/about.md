+++
title = "About"
template = "about.html"
description = "Principal Software Engineer at Broadcom. 20+ years in infrastructure, Kubernetes since 2016."

# Rendered by templates/about.html: logos, then work (newest first), then lists.
[[extra.badges]]
image = "badges/cncf-ambassador.png"
name = "CNCF Ambassador"

[[extra.badges]]
image = "badges/golden-kubestronaut.png"
name = "Golden Kubestronaut"

[[extra.work]]
org = "Broadcom"
role = "Principal Software Engineer"
period = "2023 – now"

[[extra.work]]
org = "VMware / Broadcom"
role = "Group Tech Lead, Tanzu Kubernetes Grid"
period = "Until 2024"
summary = "Tanzu R&D Top Performer Award, 2024."

[[extra.work]]
org = "VMware"
role = "Senior Member of Technical Staff"
period = "2021 – 2023"
summary = "Tech Lead for the TKG Node and Windows team. CIS/STIG compliance and automated CVE pipelines."

[[extra.work]]
org = "Loadsmart"
role = "Senior Software Engineer"
period = "2017 – 2021"
summary = "Lead backend engineer for the Port Drayage platform, in Go and Python."

[[extra.work]]
org = "Axado"
role = "Senior Software Engineer"
period = "2015 – 2017"
summary = "Freight quote API at ~10k requests per minute, acquired by Mercado Livre."

[[extra.lists]]
eyebrow = "Open source"
title = "Upstream Kubernetes"
items = [
  { label = "SIG Windows", title = "Emeritus Tech Lead", text = "Co-author of KEP-2578 and of the Windows Operational Readiness specification: a standard way to check that a cluster runs Windows workloads.", links = [
    { name = "KEP-2578", url = "https://github.com/kubernetes/enhancements/tree/master/keps/sig-windows/2578-windows-conformance" },
    { name = "Article", url = "https://kubernetes.io/blog/2024/04/03/intro-windows-ops-readiness/" },
  ] },
  { label = "SIG Release", title = "Release Signal shadow, v1.32 and v1.35", text = "Watched the tests that decide if a release can go out." },
  { label = "SIG Network", title = "NetworkPolicy conformance", text = "Helped define and test how CNI providers must enforce network policies.", links = [
    { name = "Article", url = "https://kubernetes.io/blog/2021/04/20/defining-networkpolicy-conformance-cni-providers/" },
  ] },
  { label = "2020 – now", title = "Contributor and approver", text = "Also worked in SIG Node CI and WG Component Standard. Kubernetes Contributor Award in 2021.", links = [
    { name = "The award", url = "https://www.kubernetes.dev/community/awards/2021/" },
  ] },
]

[[extra.lists]]
eyebrow = "Open source"
title = "Projects"
items = [
  { label = "kubernetes-sigs", title = "signalhound", text = "Finds failing and flaky tests on the Kubernetes release boards and drafts the reports. I created it and donated it to the project.", links = [
    { name = "GitHub", url = "https://github.com/kubernetes-sigs/signalhound" },
    { name = "Post", url = "/blog/kubernetes-ci-signal-and-signalhound/" },
  ] },
  { label = "kubernetes-sigs", title = "windows-operational-readiness", text = "Runs the tests that show if a Kubernetes cluster is ready for Windows workloads.", links = [
    { name = "GitHub", url = "https://github.com/kubernetes-sigs/windows-operational-readiness" },
    { name = "Talk", url = "https://www.youtube.com/watch?v=V3Us2IYjq8k" },
  ] },
  { label = "Personal", title = "Observatio", text = "One dashboard for operating Cluster API clusters, with an assistant that investigates failures.", links = [
    { name = "GitHub", url = "https://github.com/knabben/observatio" },
    { name = "Post", url = "/blog/embracing-vibe-ops-ai-driven-troubleshooting-for-clusterapi/" },
  ] },
]

[[extra.lists]]
eyebrow = "Speaking"
title = "Talks"
items = [
  { label = "2026", title = "Cluster API in production: surviving critical environments", role = "KCD São Paulo, in Portuguese", links = [
    { name = "Video", url = "https://www.youtube.com/watch?v=m3tL4RDJE_I" },
    { name = "Post", url = "/blog/when-clusters-break-velero/" },
  ] },
  { label = "2026", title = "Supervised development of Kubernetes controllers", role = "GopherCon LATAM, in Portuguese", links = [
    { name = "Post", url = "/blog/supervised-kubernetes-controller-development/" },
  ] },
  { label = "2025", title = "Behind the scenes: the Kubernetes test suite", role = "GopherCon LATAM, in Portuguese", links = [
    { name = "Video", url = "https://www.youtube.com/watch?v=8hx0vJwoICo" },
    { name = "Post", url = "/blog/kubernetes-ci-signal-and-signalhound/" },
  ] },
  { label = "2024", title = "Mitigating CVEs in Go applications in production", role = "GopherCon Brasil, in Portuguese", links = [
    { name = "Video", url = "https://www.youtube.com/watch?v=dFfnVehb5TQ" },
  ] },
  { label = "2024", title = "ChatLoopBackOff: Score", role = "CNCF livestream, as host", links = [
    { name = "Video", url = "https://www.youtube.com/watch?v=BRiZ0t6MYNo" },
  ] },
  { label = "2024", title = "ChatLoopBackOff: Porter", role = "CNCF livestream, as host", links = [
    { name = "Video", url = "https://www.youtube.com/watch?v=dhchwmfb0U4" },
  ] },
  { label = "2024", title = "Inside the Kubernetes API server", role = "ConFLOSS, in Portuguese", links = [
    { name = "Video", url = "https://www.youtube.com/watch?v=aJgkROAvYXs" },
    { name = "Post", url = "/blog/inside-the-api-server/" },
  ] },
  { label = "2023", title = "Service mesh without sidecars on Istio", role = "DevOps Stage", links = [
    { name = "Video", url = "https://www.youtube.com/watch?v=hxEPisk4SmI" },
  ] },
  { label = "2023", title = "The security evolution of gRPC services in the mesh", role = "gRPC Conf and IstioCon", links = [
    { name = "Video", url = "https://www.youtube.com/watch?v=VCq4fsHfFxc" },
  ] },
  { label = "2023", title = "How does Istio Ambient Mesh work?", role = "Solo.io livestream, as guest", links = [
    { name = "Video", url = "https://www.youtube.com/watch?v=tMPn0z3SMAo" },
  ] },
  { label = "2022", title = "The Windows Operational Readiness Specification", role = "KubeCon North America, Detroit", links = [
    { name = "Video", url = "https://www.youtube.com/watch?v=V3Us2IYjq8k" },
  ] },
]

[[extra.lists]]
eyebrow = "Cloud native"
title = "Community"
items = [
  { label = "Founder", title = "Cloud Native Santa Catarina", text = "A CNCF community group with 900+ members.", links = [
    { name = "The group", url = "https://community.cncf.io/cloud-native-santa-catarina/" },
  ] },
  { label = "Lead organizer", title = "KCD Brazil 2024", text = "Kubernetes Community Days in São Paulo and Florianópolis, including the first one in southern Brazil." },
  { label = "Reviewer", title = "KubeCon and Istio Day", text = "Track Chair at KubeCon North America 2023, with 85 ML/AI and Data proposals reviewed. 48 more for Istio Day North America 2024." },
]
+++

Principal Software Engineer at Broadcom. 20+ years in infrastructure, with Kubernetes since 2016. Emeritus SIG Windows Tech Lead.

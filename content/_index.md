+++
title = "Amim Knabben"
description = "Principal Software Engineer · Emeritus SIG Windows Tech Lead · CNCF Ambassador · Golden Kubestronaut"

[extra.devlab.home]
layout = "wide"
blocks = [
  # `summary` is a site addition (templates/partials/devlab/landing-actions.html)
  { type = "hero", title = "Amim Knabben", summary = "Deep dives on Kubernetes networking, OCI containers, service mesh, distributed systems and AI.", actions = [
    { label = "Read the blog", path = "/blog/" },
    { label = "GitHub", path = "https://github.com/knabben", icon = "github" },
    { label = "LinkedIn", path = "https://www.linkedin.com/in/amim", icon = "linkedin" },
  ] },
  # Custom block (templates/partials/landing-block.html): the way in for new
  # readers. `posts` sets the cards and their order, `why` replaces the summary.
  { type = "featured", id = "featured", eyebrow = "Start here", title = "Featured", posts = [
    { path = "blog/supervised-kubernetes-controller-development/index.md", why = "How I work with AI: agents diagnose a real incident, and the root causes become the spec for a controller." },
    { path = "blog/kubernetes-ci-signal-and-signalhound/index.md", why = "How I work upstream: three broken tests in a Kubernetes release, and the tool I built and donated to kubernetes-sigs." },
    { path = "blog/when-clusters-break-velero/index.md", why = "How I handle failure: what a management cluster can't afford to lose, and how to bring it back." },
  ] },
]
+++

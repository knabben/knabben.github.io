+++
title = "Amim Knabben"
description = "Principal Software Engineer · Emeritus SIG Windows Tech Lead · CNCF Ambassador · Golden Kubestronaut"

[extra.devlab.home]
layout = "wide"
blocks = [
  # `summary` is a site addition (templates/partials/devlab/landing-actions.html)
  { type = "hero", title = "Amim Knabben", photo = "images/pic.png", photo_alt = "Portrait of Amim Knabben", summary = "Deep dives on Kubernetes networking, OCI containers, service mesh, distributed systems and AI.", actions = [
    { label = "Read the blog", path = "/blog/" },
    { label = "GitHub", path = "https://github.com/knabben", icon = "github" },
    { label = "LinkedIn", path = "https://www.linkedin.com/in/amim", icon = "linkedin" },
  ] },
  # Custom block (templates/partials/landing-block.html): the newest posts with
  # `featured = true` in [extra], at most `limit`.
  { type = "featured", id = "featured", eyebrow = "Writing", title = "Featured", limit = 3 },
]
+++

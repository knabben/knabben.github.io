+++
title = "Blog"
description = "Deep dives on Kubernetes networking, OCI containers, service mesh, distributed systems and AI."
sort_by = "date"
paginate_by = 7   # one lead post + three rows of two
generate_feeds = true
template = "blog.html"
page_template = "blog-page.html"

# Chips above the list (templates/partials/topic-chips.html); series are automatic.
[extra]
topics = [
  { label = "Kubernetes", tag = "kubernetes" },
  { label = "Windows", tag = "windows" },
  { label = "Networking", tag = "networking" },
  { label = "AI", tag = "ai" },
]
+++

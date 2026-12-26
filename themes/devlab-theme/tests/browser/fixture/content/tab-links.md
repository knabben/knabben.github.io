+++
title = "Shareable tabs"
+++

# Install

{% <devlab.tabs sync="link-platform" label="Install platform"> %}
{% <devlab.tab name="Linux" value="linux"> %}
<h3 id="linux-install">Linux installation</h3>

Linux installation details.
{% </devlab.tab> %}
{% <devlab.tab name="Windows" value="windows"> %}
<h3 id="windows-install">Windows installation</h3>

Windows installation details.
{% </devlab.tab> %}
{% </devlab.tabs> %}

# Configure

{% <devlab.tabs sync="link-platform" label="Configure platform" query="platform"> %}
{% <devlab.tab name="Linux" value="linux"> %}
<h3 id="linux-config">Linux configuration</h3>

Linux configuration details.
{% </devlab.tab> %}
{% <devlab.tab name="Windows" value="windows"> %}
<h3 id="windows-config">Windows configuration</h3>

Windows configuration details.
{% </devlab.tab> %}
{% </devlab.tabs> %}

# Package manager

{% <devlab.tabs label="Package manager" query="package-manager"> %}
{% <devlab.tab name="npm" value="npm"> %}
npm instructions.
{% </devlab.tab> %}
{% <devlab.tab name="pnpm" value="pnpm" selected={true}> %}
pnpm instructions.
{% </devlab.tab> %}
{% </devlab.tabs> %}

# Other platforms

{% <devlab.tabs sync="link-platform" label="Other platforms"> %}
{% <devlab.tab name="Windows" value="windows"> %}
Windows alternative instructions.
{% </devlab.tab> %}
{% <devlab.tab name="macOS" value="mac"> %}
<h3 id="mac-alternative">macOS alternative</h3>

macOS alternative instructions.
{% </devlab.tab> %}
{% </devlab.tabs> %}

# Nested instructions

{% <devlab.tabs label="Outer instructions" query="outer"> %}
{% <devlab.tab name="Summary" value="summary"> %}
Summary instructions.
{% </devlab.tab> %}
{% <devlab.tab name="Details" value="details"> %}
{% <devlab.tabs label="Inner instructions" query="inner"> %}
{% <devlab.tab name="Basic" value="basic"> %}
Basic nested instructions.
{% </devlab.tab> %}
{% <devlab.tab name="Advanced" value="advanced"> %}
<h3 id="nested-advanced">Nested advanced instructions</h3>

Advanced nested instructions.
{% </devlab.tab> %}
{% </devlab.tabs> %}
{% </devlab.tab> %}
{% </devlab.tabs> %}

<h2 id="unrelated">Unrelated heading</h2>

This heading is outside every tab panel.

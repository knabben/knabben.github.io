+++
title = "Horizontally scrollable content"
+++

## Ordinary tables

| Parameter | Example | Notes |
| --- | --- | --- |
| Installation | unbrokenconfigurationvaluewithfortycharacters | A long value. |

| Name | State |
| --- | --- |
| A | Ready |

## Named scrolling region

{% <devlab.scroll_region label='Download formats & "platforms"'> %}
| Parameter | Example | Notes |
| --- | --- | --- |
| Installation | unbrokenconfigurationvaluewithfortycharacters | A long value. |
{% </devlab.scroll_region> %}

## Authored focus behavior

<table tabindex="-1" aria-label="Author-controlled table"><tr><th>Parameter</th><th>Example</th></tr><tr><td>Installation</td><td>unbrokenconfigurationvaluewithfortycharacters</td></tr></table>

## Diagram

{% <devlab.diagram id="overflow-diagram" label="Build pipeline" description="Sources are built and published."> %}
flowchart TD
  source["Unbrokenconfigurationvaluewithfortycharacters"]
  output["Published HTML"]

  source --> output
{% </devlab.diagram> %}

## Tag targets

<ul class="post-tags"><li><a href="#tag-targets" rel="tag">C</a></li><li><a href="#tag-targets" rel="tag">C#</a></li><li><a href="#tag-targets" rel="tag">release</a></li></ul>

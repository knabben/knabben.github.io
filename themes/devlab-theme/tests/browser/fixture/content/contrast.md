+++
title = "Readable content controls"
+++

A paragraph with an [ordinary link](@/_index.md) and **[an emphasized link](@/_index.md)**.

- A list with a [documentation link](@/docs/_index.md).

<p><a class="button" href="../">Standalone action</a></p>

## Callouts

{% <devlab.callout type="info"> %}
Use `zola build` to create the site.
{% </devlab.callout> %}

{% <devlab.callout type="warning"> %}
Restart `zola serve` when configuration changes.
{% </devlab.callout> %}

{% <devlab.callout type="error"> %}
Run `zola check` before publishing.
{% </devlab.callout> %}

{% <devlab.callout type="tip"> %}
Keep the generated `public/` output.
{% </devlab.callout> %}

## Syntax colors

```bash,name=build.sh,linenos
# Installation
echo "Building DevLab"
zola build --base-url "https://example.test/project/"
```

```rust,linenos,hl_lines=2-3
fn main() {
    println!("This line is highlighted");
    // Comments must also remain readable.
    let ready = true;
}
```

```toml
# Installation
theme = "devlab-theme"
compile_sass = true
```

```markdown
# Installation
**Readable** [documentation](https://example.test)
```

## Cards

{% <devlab.card title="Guide" href="@/docs/_index.md"> %}
The card body can also contain an [ordinary link](@/docs/_index.md).
{% </devlab.card> %}

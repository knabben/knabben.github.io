+++
title = "Printable disclosures"
+++

## Details and nested answers

{% <devlab.details summary="Closed release answer"> %}
The closed release answer must appear in the printed document.

<details>
  <summary>Nested release answer</summary>
  <p>The nested release answer must also appear in the printed document.</p>
</details>
{% </devlab.details> %}

## Native exclusive groups

<details name="release-options" open>
  <summary>Open release option</summary>
  <p>The initially open release option remains open on screen.</p>
</details>
<details name="release-options">
  <summary>Closed release option</summary>
  <p>The exclusive closed release option is included when printing.</p>
</details>

## Closed file-tree folders

{% <devlab.file_tree label="Printed source files"> %}
{% <devlab.folder name="Closed source folder" open={false}> %}
{{<devlab.file name="closed-folder-entry.txt" note="An entry inside a closed folder" />}}
{% <devlab.folder name="Nested source folder" open={false}> %}
{{<devlab.file name="nested-folder-entry.rs" note="An entry inside two closed folders" />}}
{% </devlab.folder> %}
{% </devlab.folder> %}
{% </devlab.file_tree> %}

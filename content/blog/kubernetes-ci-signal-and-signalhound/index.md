+++
title = "Testing Kubernetes: three broken tests, an Odyssey, and signalhound"
description = "How Kubernetes is tested before a release, three failures told through the Odyssey, and the tool it led to."
date = 2025-05-06   # the talk, GopherCon Latam 2025 (5-6 May)

[taxonomies]
tags = ["kubernetes", "testing", "ci", "sig-release", "testgrid", "go", "open-source"]
series = ["Scaling Agents on Kubernetes"]
+++

Kubernetes v1.32 was named [Penelope](https://kubernetes.io/blog/2024/12/11/kubernetes-v1-32-release/), after the woman who waits for Odysseus to come home in the *Odyssey*. I was a Release Signal shadow for that release. A shadow is an apprentice: you do the daily work next to a lead and learn the role by doing it. My work was to watch the tests, and by the end the name made sense to me.

This post is the companion to my GopherCon Latam 2025 talk, "Por trás dos bastidores: Explorando a suíte de Testes do Kubernetes" (in Portuguese). It shows how Kubernetes is tested, how the project decides that a commit can be released, and three tests that broke within a week of each other, each with its own scene from the *Odyssey*. It ends with [signalhound](https://github.com/kubernetes-sigs/signalhound), the tool that came out of that work and now lives in kubernetes-sigs.

{{ <site.youtube id="8hx0vJwoICo" title="Por trás dos bastidores: Explorando a suíte de Testes do Kubernetes, GopherCon Latam 2025" caption="The talk at GopherCon Latam 2025, in Portuguese (30 minutes)." /> }}

## How Kubernetes is tested

Kubernetes is built by special interest groups, or SIGs. Most of them own a part of the product, such as networking, storage or nodes. Two of them serve all the others: SIG Testing provides the frameworks and the CI, and SIG Release turns the result into a version.

The tests follow the usual pyramid:

| Level | What it runs against | What it's good at |
|---|---|---|
| **Unit** | Nothing outside the test: no network, no cluster | Fast checks of one package, usually as a table of cases |
| **Integration** | A real etcd and an API server on the same machine | Components talking through the API |
| **End to end** | A whole cluster, with tests written in Ginkgo | What a user would see, in several steps |

The higher you go, the more of the system you cover, and the slower and harder to debug the test gets. The three stories below come from one level each.

## The job: go or no-go

Kubernetes ships about three minor releases a year. Each one is run by a volunteer release team, split into roles such as Enhancements, Docs, Communications and Release Signal. Release Signal answers one question every time a version is about to be cut: is this commit healthy? The answer is a "go" or a "no-go".

The evidence lives on two [TestGrid](https://testgrid.k8s.io) dashboards:

| Dashboard | What's on it | What a failure means |
|---|---|---|
| **sig-release-master-blocking** | Jobs that must be fast, frequent and stable | "Jobs red, do not release" |
| **sig-release-master-informing** | Useful jobs that don't meet that bar: slower, less frequent or harder to maintain | A warning that can still stop a release |

A job has to earn its place on the blocking board. The [published criteria](https://github.com/kubernetes/sig-release/blob/master/release-blocking-jobs.md) say it must, among other things:

- run at least every 3 hours, and finish in 120 minutes or less (75th percentile over a week);
- be able to pass three times in a row against the same commit;
- have passed 75% of its runs in a week, and never failed more than 10 in a row;
- be owned by a SIG that responds when it breaks.

At decision time, a blocking job needs three green runs in a row. With one run every three hours, that's nine hours of waiting per fix, or about two decisions a day. That's why a test that fails at random is so expensive at the end of a release.

### Failing or flaking

TestGrid shows a tab for each job, with tests as rows and runs as columns. It reduces each tab to one status:

- **PASSING**: every recent column is green.
- **FLAKY**: at least one recent column has a failed cell.
- **FAILING**: a test has failed enough runs in a row to raise an alert.

A failing test usually points at a commit. A flaky one passes and fails on the same code, so it points at a race, a timeout or the environment. The [Release Signal handbook](https://github.com/kubernetes/sig-release/tree/master/release-team/role-handbooks/release-signal) turns the two boards into one color:

| Blocking | Informing | Signal |
|---|---|---|
| passing | passing or flaking | 🟢 |
| flaking | passing or flaking | 🟡 |
| failing | anything | 🔴 |
| anything | failing | 🔴 |

A release cut only has two answers, so yellow counts as a no-go until someone from the owning SIG confirms that the flake isn't a blocker.

You can ask TestGrid the same question from a terminal:

```bash
curl -s https://testgrid.k8s.io/sig-release-master-blocking/summary |
  jq -r 'to_entries[] | select(.value.overall_status != "PASSING")
         | "\(.value.overall_status)  \(.key)  \(.value.status)"'
```

On 26 December 2026, 18 of the 22 blocking tabs were passing and four were flaky:

```text
FLAKY  ci-node-crio-conformance  Tab stats: 8 of 9 (88.9%) recent columns passed (3569 of 3571 or 99.9% cells)
FLAKY  gce-cos-master-default  Tab stats: 8 of 9 (88.9%) recent columns passed (13767 of 13770 or 100.0% cells)
FLAKY  integration-master  Tab stats: 8 of 9 (88.9%) recent columns passed (1312 of 1314 or 99.8% cells)
FLAKY  kind-master-beta-features  Tab stats: 9 of 10 (90.0%) recent columns passed (15388 of 15390 or 100.0% cells)
```

Three failed cells out of 13,770 are enough to turn a board yellow. Somebody has to open that tab and find out which three.

## From a red cell to an issue

Four systems are involved between a broken test and the person who can fix it:

{% <devlab.diagram id="signal-path" label="From a test run to an issue" description="Prow runs the job and stores its results, TestGrid shows them as a grid, Triage groups similar failures, and Release Signal turns them into a GitHub issue and a Slack message"> %}
flowchart LR
  prow["Prow<br/>runs the job<br/>stores logs and JUnit"] --> tg["TestGrid<br/>tests x runs<br/>blocking and informing"]
  prow --> tr["Triage<br/>groups similar failures<br/>across all jobs"]
  tg --> rs["Release Signal<br/>failure or flake?<br/>since when?"]
  tr --> rs
  rs --> gh["GitHub issue<br/>kind and SIG labels"]
  rs --> sl["Slack<br/>#release-ci-signal"]
{% </devlab.diagram> %}

1. **Prow**, the project's CI system, runs the job and keeps the logs and the JUnit results.
2. **TestGrid** draws those results as a grid. That's where you notice the red cell.
3. **Triage** groups similar failures across every job, so you can tell a local problem from a global one.
4. **You** open an issue in kubernetes/kubernetes with the job, the test, when it started, the links and the error, label the SIG that owns it, and post it in `#release-ci-signal`.

The issue stays open until the test is stable, not until a fix is merged.

## Three problems, three scenes

Code freeze for v1.32 was 02:00 UTC on 8 November 2024. The days before a freeze are when everybody merges, so they're also when things break. These are the three problems I used in the talk, each next to its scene:

| Scene | In the *Odyssey* | The problem in Kubernetes | How it was solved |
|---|---|---|---|
| **Book V** | Zeus orders Calypso to let Odysseus go | A unit test that failed half the time | Reverted the same night, then merged again with the test fixed |
| **Book VIII** | The Phaeacians give him a ship | An integration package that ran out of time | People who knew the scheduler split the package the same day |
| **Book XXII** | He faces the suitors in his own house | A beta feature that broke volumes on Windows | Sent back to alpha, and fixed for the next release |

### Unit: Calypso's island

{{ <site.scene src="images/odyssey-book-5-hermes-calypso.jpg" alt="Hermes flies in to tell Calypso, who sits beside Odysseus, that she must let him go" book="Book V" story="Calypso has kept Odysseus on her island for years. Zeus sends Hermes to say that this is not his fate. She has to let him go, and he builds a raft and sails." ci="A merged pull request is not home yet. If it breaks the main branch, the order comes from above: it is reverted, and the author builds a better raft and tries again." credit="Gerard de Lairesse, Hermes Ordering Calypso to Release Odysseus, c. 1670. Public domain." /> }}

**The problem.** On a large cluster, thousands of kubelets were reporting node status at almost the same moment, every five minutes, and the API server's CPU spiked each time ([#124202](https://github.com/kubernetes/kubernetes/issues/124202)). The fix spread the load by adding a random delay of up to 50% either way after a node status change:

```go
func (kl *Kubelet) calculateDelay() time.Duration {
	return time.Duration(float64(kl.nodeStatusReportFrequency) * (-0.5 + rand.Float64()))
}
```

It merged on 6 November, and `TestUpdateNodeStatusWithLease` started to flake ([#128633](https://github.com/kubernetes/kubernetes/issues/128633)). The test set the report frequency to one minute, moved a fake clock forward one minute and expected an update. With the new delay, the update was due anywhere between 30 and 90 seconds, so the test was a coin toss.

**How it was solved.** The change was [reverted](https://github.com/kubernetes/kubernetes/pull/128629) in under eight hours and [merged again](https://github.com/kubernetes/kubernetes/pull/128640) ten hours after that, with one more line changed, in the test:

```diff
-	kubelet.nodeStatusReportFrequency = time.Minute
+	kubelet.nodeStatusReportFrequency = 30 * time.Second
```

At 30 seconds the longest possible wait is 45 seconds, always inside the one-minute step. The feature was right, and the test was assuming something that was no longer true.

The tool that settles this kind of argument is [stress](https://pkg.go.dev/golang.org/x/tools/cmd/stress). It runs a compiled test in a loop until you can see the failure rate:

```bash
go install golang.org/x/tools/cmd/stress@latest
go test ./pkg/kubelet -race -c
stress ./kubelet.test -test.run TestUpdateNodeStatusWithLease
```

### Integration: the Phaeacians' ship

{{ <site.scene src="images/odyssey-book-8-phaeacians.jpg" alt="A harbour at sunrise with tall ships, as Odysseus leaves the land of the Phaeacians" book="Book VIII" story="Odysseus washes up among the Phaeacians and tells the king his story. The king gives him a ship, and its crew takes him home while he sleeps." ci="The root cause is not always something you can find alone. Tell the story well, with the logs and the dates, and people who know that part of the code will take it from there." credit="Claude Lorrain, Port Scene with the Departure of Odysseus from the Land of the Phaeacians, 1646. Public domain." /> }}

**The problem.** On 7 November, `integration-master` went red on the blocking board with `TestMultipleSchedulers` in the error ([#128660](https://github.com/kubernetes/kubernetes/issues/128660)):

```text
panic: test timed out after 10m0s
	running tests:
		TestMultipleSchedulers (10s)
```

`TestMultipleSchedulers` had only been running for 10 seconds. The 10 minutes are Go's default timeout for a whole test binary, and there is one binary per package. The scheduler package had been growing for a while, a [new set of tests](https://github.com/kubernetes/kubernetes/pull/127946) merged that morning pushed it over the limit, and the test that happened to be running took the blame.

**How it was solved.** The first replies on the issue worked it out in under twenty minutes: a scheduler maintainer suspected a per-package timeout, another contributor confirmed it, and the maintainer offered to split the tests. [The fix](https://github.com/kubernetes/kubernetes/pull/128661) moved the queueing tests to a package of their own, with its own 10 minutes. The issue was opened at 11:49 UTC, and the fix was merged at 21:07 the same day.

### End to end: the suitors

{{ <site.scene src="images/odyssey-book-22-suitors.jpg" alt="Penelope works at her loom with her back to the suitors, who lean in through the windows" book="Book XXII" story="Home at last, Odysseus finds the suitors living in his house. He beats them with the help of his son Telemachus and a few loyal servants." ci="The last fight is at home: more test coverage for alpha and beta features, before something nobody expected moves in." credit="John William Waterhouse, Penelope and the Suitors, 1912. Public domain." /> }}

**The problem.** In-place Pod vertical scaling graduated to beta on 12 November, under a freeze extension, which switched it on by default. `capz-windows-master`, on the informing board, had its last good run that evening. I opened [#128783](https://github.com/kubernetes/kubernetes/issues/128783) the next day.

The failures looked unrelated to the feature: secrets and ConfigMaps mounted in Windows Pods had the wrong permissions. The connection was three steps away. The feature saves its state in a file, and creates the directory for it with mode `0755`. That directory was the kubelet's root directory, which already existed. On Linux, `MkdirAll` leaves an existing directory alone. The kubelet's Windows version changed its permissions anyway, and the volumes underneath were affected.

**How it was solved.** The [promotion was reverted](https://github.com/kubernetes/kubernetes/pull/128875) on 20 November, three weeks before the release, so v1.32 shipped with the feature still in alpha. The [real fix](https://github.com/kubernetes/kubernetes/pull/129242) came in January: if the directory exists, do nothing. The feature reached beta in v1.33.

No test had covered this combination while the feature was in alpha. A job on the informing board, the one that "only" informs, is what caught it.

## The return

{{ <site.scene src="images/odyssey-book-23-penelope.jpg" alt="Euryclea leans over the sleeping Penelope to wake her" book="Book XXIII" story="Wake up Penelope, my dear child, and see with your own eyes something that you have been wanting this long time past." ci="The release ships. After months of enhancements, freezes, reverts and red cells, v1.32 is out." credit="Angelica Kauffman, Penelope Awakened by Euryclea, 18th century. Public domain. Text: Samuel Butler's translation." /> }}

v1.32 came out on 11 December 2024, the last release of the year the project turned ten. Ten years is also how long Odysseus took to get home from Troy. The release team chose Penelope for her weaving: like her, each release adds some things and undoes others. By then I had seen plenty of both.

The problems I listed at the end of the talk haven't gone away:

- **Flakes outlive releases.** When a flake doesn't block, it tends to stay. Each of these three failures had an exact cause: a random delay, a shared timeout, a directory. "It's just a flake" would have hidden at least the first one.
- **Everybody merges before the freeze.** The breakage arrives all at once, when there's the least time to look at it.
- **New features arrive with gaps.** Alpha and beta code is where coverage is thinnest.

Somebody has to be watching when it happens, and that part was my job.

## The chore

None of those three stories is about filling in a form, but that's where my time went. For each red cell I would open TestGrid, click through to Prow, copy the error, build the Triage link, paste it all into the issue template, and then write the same thing again for Slack. At the end of the v1.32 cycle that took around two hours of every weekend, and I was close to giving up on the role.

So on 27 October 2024 I started a command-line tool, first called `stalker`. It had two panels of formatted text by the end of the day, and it could create the draft issue on GitHub a week later. By my own estimate, it cut the time I spent on this by 60 to 70%.

## The answer: signalhound

`signalhound abstract` opens a terminal interface with everything on the two boards that isn't passing:

{{ <site.figure src="images/signalhound-tui.png" alt="signalhound in a terminal: a list of flaky and failing TestGrid tabs, the tests of the selected tab, a Slack message and a GitHub issue" caption="signalhound in October 2025. Purple is flaky, red is failing. The copy shortcut in the footer has changed since then: it's now yy." /> }}

Pick a tab, pick a test, and the bottom two panels are filled in:

- **Slack Message**: one line with the state, the board, the test, and the Prow and Triage links.
- **GitHub Issue**: the project's own failing-test or flaking-test template, already completed.

Press `yy` in a panel to copy it. In the GitHub panel, `Ctrl-B` creates the issue as a draft on the [CI Signal board](https://github.com/orgs/kubernetes/projects/68). It's a draft on purpose: the tool gathers the facts, and a person still decides if they're worth someone's time.

### How it reads TestGrid

TestGrid answers in JSON, so there is no scraping. Two requests are enough:

{% <devlab.diagram id="signalhound-flow" label="How signalhound builds a report" description="signalhound requests the dashboard summary, keeps failing and flaky tabs, requests each tab's table, and builds the Slack message and the GitHub draft"> %}
sequenceDiagram
  participant U as You
  participant S as signalhound
  participant T as TestGrid
  participant G as GitHub
  U->>S: signalhound abstract
  S->>T: GET /{dashboard}/summary
  T-->>S: one status per tab
  S->>S: keep FAILING and FLAKY
  S->>T: GET /{dashboard}/table?tab={tab}
  T-->>S: failed tests, messages, timestamps
  S-->>U: Slack line and issue text
  U->>S: Ctrl-B
  S->>G: draft issue on the CI Signal board
{% </devlab.diagram> %}

The first request is the one from the `curl` example. The second returns the tests in a tab, and for each one a short text per run, empty when the run passed. That's all it takes to count failures and find the most recent one:

```go
for i, shortText := range te.ShortTexts {
	if shortText == "" {
		continue
	}

	if firstFailureIndex < 0 {
		firstFailureIndex = i
	}

	formattedStatus := formatTestStatus(shortText, timestamps[i], te.Messages[i])
	output.WriteString(formattedStatus)
	failureCount++
}
```

Columns go from newest to oldest, so the first failure in the list is the latest one. Its index also gives the build number, which is the missing piece of the Prow URL.

### Try it

You need Go 1.26 or later. Reading the boards needs no credentials, and the token is only used to create drafts:

```bash
git clone https://github.com/kubernetes-sigs/signalhound.git
cd signalhound
export SIGNALHOUND_GITHUB_TOKEN=<your token>   # optional, for Ctrl-B
make run
```

By default it lists every flake and failure. The flags narrow that down, or point it at another release:

```bash
go run . abstract --min-failure 2 --min-flake 3 --refresh-interval 300
go run . abstract --dashboards sig-release-1.35-blocking,sig-release-1.35-informing
```

There's also a controller, for watching a board without a person in front of it. A `Dashboard` resource names the board and the thresholds, and the controller exports what it finds as `testgrid_*` metrics for Prometheus:

```yaml
apiVersion: testgrid.holdmybeer.io/v1alpha1
kind: Dashboard
metadata:
  name: dashboard-sample
spec:
  dashboardTab: sig-release-master-blocking
  minFailures: 2
  minFlakes: 3
```

### From my account to kubernetes-sigs

When I came back as a shadow for v1.35, the tool came with me, and the rest of the signal team started to use it. That changed it quickly. ChengHao Yang ([tico88612](https://github.com/tico88612)), the v1.35 lead, moved every timestamp to UTC. [Ben Petersen](https://github.com/benjaminapetersen) made copying work on macOS and Linux, because until then it only worked on my own setup, WSL. [Prajyot Parab](https://github.com/Prajyot-Parab) fixed the Triage links and added the kind labels to the issue templates.

A tool that a release team depends on shouldn't live in one person's account. On 29 October 2025 I asked for a repository in [kubernetes/org#5960](https://github.com/kubernetes/org/issues/5960). The process is public and short: say what the project is, which SIG sponsors it and who maintains it, then wait for the approvals. SIG Release took it in, `kubernetes-sigs/signalhound` was created on 5 November, and the code moved the same day.

The best sign that it worked is that most of the changes no longer come from me. In 2026, [Keisuke Ishigami](https://github.com/kei01234kei) added the vim-style keys, ChengHao Yang added the flag for other dashboards, and [Sean McGinnis](https://github.com/stmcginnis) has kept CI and the dependencies up to date. The latest commit, as I write this in December 2026, is three days old.

### What it doesn't do yet

- **It can miss a flake.** In an hourly job, a flake leaves TestGrid's recent window after about nine good runs, the tab goes back to PASSING, and signalhound skips it ([#22](https://github.com/kubernetes-sigs/signalhound/issues/22)).
- **"First failure" isn't the first failure.** The issue template is filled with the oldest run in the window, whether it failed or not. My own #128783 says the Windows test had been failing since 29 October, when its last good run was on 12 November. Check the grid before you trust that line.
- **It doesn't know who owns the test.** The `/sig` line comes out empty, even when the test name has the SIG in it ([#24](https://github.com/kubernetes-sigs/signalhound/issues/24)).
- **The controller refreshes slowly.** It can go about ten hours without reading a board again ([#143](https://github.com/kubernetes-sigs/signalhound/issues/143)).

All four are open to contributions.

## What's next: an agent that reads it all

signalhound stops where the reading starts. It tells you which cell is red and drafts the report. Then a person opens the log, looks for the same failure in other jobs, compares the commits between the last green run and the first red one, checks if somebody already filed it, and works out who to ask. All three stories above were solved by someone doing exactly that.

Most of that is reading, and it's spread over dozens of tabs. So the next step is an agent that goes through all of it: every board, every failing test, the logs behind them and the commits in between, and comes back with a likely cause and the evidence for it. The rule stays the same as in signalhound: the agent brings the facts, and a person decides what becomes an issue.

I haven't built it yet. The first version of the tool could send an error to a language model and print the answer, and I showed that in the talk, but one error without its context isn't much to reason about. Giving an agent the whole picture, and a safe place to run while it reads, is what the rest of this series is about.

## References

- The talk, in Portuguese: <https://www.youtube.com/watch?v=8hx0vJwoICo>
- Kubernetes v1.32, Penelope: <https://kubernetes.io/blog/2024/12/11/kubernetes-v1-32-release/>
- The *Odyssey*, translated by Samuel Butler: <https://www.gutenberg.org/ebooks/1727>
- signalhound: <https://github.com/kubernetes-sigs/signalhound>
- The donation request: <https://github.com/kubernetes/org/issues/5960>
- Release Signal handbook: <https://github.com/kubernetes/sig-release/tree/master/release-team/role-handbooks/release-signal>
- Release-blocking jobs and criteria: <https://github.com/kubernetes/sig-release/blob/master/release-blocking-jobs.md>
- TestGrid: <https://testgrid.k8s.io>
- Triage: <https://go.k8s.io/triage>
- Prow: <https://docs.prow.k8s.io>

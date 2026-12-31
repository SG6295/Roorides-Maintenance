# NVS Delivery Playbook

How every piece of work on NVS Maintenance goes from idea to production. It replaces "How we work" (rules 1–15) in CLAUDE.md.

- **The owner** is the product owner, not a software engineer. They give the inputs, take the product decisions, test on staging and merge.
- **Claude does everything else,** including all coordination, and takes every technical decision itself with a one-line reason.
- A bracket names the miss that taught a line, e.g. (MAIN-226). "(owner, 30 Dec)" marks a rule the owner set that day.
- §1–§5 are for everyone. §6 onward are Claude's working checklists; the owner can skip them.

---

## 1. Who and where

| | |
|---|---|
| **Lead chat** | One chat per piece of work, named "Lead chat for &lt;work&gt;". Talks to the owner, splits the work, starts the helpers and checks what they hand back. The only chat that writes to the canvas or puts work on staging. |
| **Helpers** | Sub-agents the lead starts. Several investigate at once; one builds each Part in its own **worktree** (a separate copy of the code on its own branch). Anything a helper needs from the owner goes through the lead. |
| **Canvas** | One design page per epic: the tracker, each Part's screens, each Part's Test board. Every question, answer and find is a comment thread pinned to the screen it's about. |
| **Guide file** | `~/.claude/plans/<work>-guide.md`: the Parts, order, every decision as agreed, the misses list, and each worktree with its helper's state. A new lead chat can pick up from it alone. |
| **Staging queue** | `~/.claude/plans/staging-queue.md`, shared by every chat: who holds staging now, who's next, and who is using the owner's browser. Read before any push or sign-in. |
| **Jira** | The tickets. The canvas tracker, the guide file and Jira always agree. |

## 2. Pick the path

When work is mentioned, Claude first checks Jira for an existing ticket, asks "now or later?" (MAIN-217), then picks the path and says why. Re-check the path whenever the work grows.

| Path | When | How |
|---|---|---|
| **Epic** | A new module, or work that must split (4 Roadmap) | Three sessions on a canvas. Stages 1–4 once; 5–8 for **every** Part before session 2 ends; then 9–13 Part by Part. |
| **Release** | One ticket | The same three sessions on a one-Part canvas. |
| **Quick** | One bug or tweak: at most 1 migration, no new screen, one role | In chat, no canvas: 5 → 6 and 8 shown together → 9 → 10 → 11 → 12 → 13 (short). Still its own worktree and its turn in the staging queue. |
| **Later** | Filed now, built another day | 6 Ticket only, with "To investigate: …". |

A look-only find (wrapping, spacing): one plain sentence and a screenshot; the owner decides whether it gets a ticket (MAIN-231).

**Switching mid-epic:** a Part already being built finishes the old way; Parts not started move to this way.

## 3. The owner's three sessions

```mermaid
flowchart LR
  S1["Session 1 · Inputs<br/>you give the problem, users, today's workflow"] --> P["Lead + helpers<br/>investigate, draw and plan every Part"]
  P --> S2["Session 2 · Doubts<br/>you answer every question on the canvas"]
  S2 --> B["Helpers build + test each Part<br/>side by side, in their own worktrees"]
  B --> S3["Session 3 · Test, per Part<br/>you test on staging, comment, merge"]
  S3 -->|next Part| B
  S3 --> C["Close<br/>you approve the retro in one reply"]
  classDef you fill:#b8f5d0,stroke:#0b0b0b,color:#0b0b0b
  class S1,S2,S3,C you
```
Mint boxes are the owner's.

| Session | Comes after stages | The owner… |
|---|---|---|
| **1 Inputs** | 1–3 | tells the problem, who it's for and how it works today, in one sitting; checks the write-up. |
| **2 Doubts** | 4–8, all Parts | answers every question as canvas comments: Parts and order, each ticket and its decisions, screens, phone or desk, plans, test data. At the **start** grants all access: every login, every file download, "Always allow" for each site, and commits without the schema hook in Part worktrees (§6, 9 Build). |
| **3 Test** | 11, per Part | tests from the Part's Test board, leaves finds as comments, merges. |
| **Close** | 13 | approves the retro's rule, memory and ticket updates in one reply. |

- **Between sessions Claude does not stop** for anything already approved. Only two things interrupt: a point the plan doesn't cover (one comment; that Part stops, others carry on), and a blocker only the owner can clear, such as a refused sign-in (71-session review, 22 Dec: 116 of ~810 stops were avoidable).
- **If the owner is away,** helpers keep building and testing what doesn't need staging. A Part waiting on staging stays there; the waiting items are listed at the top of the next message. Nothing is decided on the owner's behalf.
- **Every message ends with the owner's next step** in one line, naming the session: "Next: **2 Doubts** — 4 questions wait on the Part 2 screens."

## 4. When scope grows

Answering questions uncovers work. It must surface in session 2, not mid-build. The lead re-sizes after every answer and handles each one of four ways, noted on the tracker as "from your answer to …":

| Case | When | What happens |
|---|---|---|
| **Fold into a Part** | Small; belongs with planned work | The Part's screens and ticket are updated; the thread says so. |
| **A new Part** | Big or risky enough (money, stock, deletes) to ship alone | Added to the tracker in order; the owner approves the new list. |
| **Later** | Not needed for this epic to work | Filed as a ticket with what's left to investigate; not built now. |
| **Change the plan** | It changes the approach itself | By how much moves, below. |

```mermaid
flowchart LR
  A[Change the plan] --> Q{How much of the plan moves?}
  Q -->|one Part| T1["1 · Re-plan that Part<br/>you approve its changes; others carry on"]
  Q -->|several Parts| T2["2 · Redraw the roadmap beside the old<br/>affected builds pause; you approve it"]
  Q -->|the approach, most Parts,<br/>or a second change| T3["3 · Back to session 1<br/>unbuilt Parts restart; shipped Parts stay"]
```

- **One change of plan per epic.** Steps 1 and 2 use it up; a second change always goes to step 3, because the inputs were too thin (owner, 30 Dec). Shipped Parts are never re-planned.
- **Scope closes at the end of session 2, and a build adds nothing.** A helper that meets anything the plan doesn't cover, even a file, table or screen the plan doesn't list, stops that Part, and the lead raises it as one comment.

**A find in testing** is sized in one line in its thread before anyone touches it. The lead proposes the size and the owner can overrule it. Check these in order, biggest first; when torn between two, pick the bigger:

1. **Wrong inputs:** the problem, users or workflow was misunderstood. The owner confirms; the branch is set aside unmerged; the Part restarts at 1 Discover in a fresh worktree.
2. **Change the plan:** it breaks the plan for an unbuilt Part. As above; affected builds pause, the rest carry on.
3. **Fix now:** inside this Part's acceptance criteria, with no new migration, screen or role. Fixed in this PR.
4. **Later:** new work the Part can do without. Filed as a ticket.

**A find in a shipped Part** never reopens it. It becomes a Bug naming that Part's ticket in "Introduced in", then:
- **harming prod now** (money, stock, lost data): a Quick fix. If a Part is on staging, the owner chooses: ship the fix with that Part, or wait until it merges;
- **wrong inputs:** a new Part from 1 Discover;
- **anything else:** Later, or a new Part;
- **the Part under test relies on the wrong behaviour:** it pauses, and that is the epic's change of plan.

Shipped work is undone only by a revert PR the owner merges, never by resetting main.

## 5. Keeping decisions from getting lost

- Claude opens a thread for each open question, pinned to the screen it affects; the page starts with a few lines on the whole flow. The owner opens a thread anywhere and sends it to Claude.
- **A lead chat reads every thread, resolved ones too,** before anything else: when it starts, and after it is summarised (owner, 30 Dec).
- **Agreed means written down.** What a thread agrees goes onto the canvas and into the guide file before the reply, and the reply says where. Never "I'll write it later" (owner asked where it was, 30 Dec).
- **A thread is resolved only when the text, the diagrams and the tracker all match it** (owner, 30 Dec): after a sign-off or a fix the owner named. Otherwise it stays open.
- **One writer.** Only the lead chat edits the canvas. A change made by Claude inside the page doesn't know this chat's history, so the lead checks it and keeps or undoes it, saying which (a bulky chart added from the page, 31 Dec).
- **Connection.** The lead reconnects to the canvas at the start of each session. If the connection drops, it tells the owner to type "check comments" in chat. If the canvas itself is lost, the guide file holds every decision.
- **Pointers** give the canvas link and the exact section heading (owner unsure which page, 30 Dec).
- **Cold review before showing.** A fresh helper reads any finished document (Playbook, ticket, deck) against its sources before the owner sees it, as the build-readiness check does for plans (Playbook draft shown with gaps, 31 Dec).
- **Answer the original request.** Before refining something another chat or the page made, re-read what the owner asked for and answer that (scope chart, 31 Dec).

## 6. The stages

### Epic stages (lead chat, once per epic)

**1 Discover ≈ BRD**
- Write up the problem, each role's goals, the on-screen words for things and today's workflow on the canvas.
- Size the problem from prod data first; record what was rejected and the figure that ruled it out (MAIN-54).
- Ask every question in one sitting, each opening with a real business situation.

**2 Define ≈ PRD**
- Flows per role and a numbered decision list.
- **Logic first, screens second:** a rule decision (who, how much, what happens when) is asked in plain text with a worked example from real data; screens come once the logic is agreed (MAIN-249).
- What existing rules or the owner's own words already answer is stated as decided, not asked (MVI prototype, 16 Dec).

**3 Sign-off:** if the owner wants stakeholders to weigh in, a short deck with its open questions; their answers go on the canvas. → **Session 1 ends.**

**4 Roadmap**
- **Split** when pieces ship alone; risky work (money, ledgers, stock, scrap, deletes) mixes with low-risk work; or it needs more than 2–3 migrations, ~10 acceptance criteria, ~8 decisions, or screens for several roles. Dependency order, lowest risk first (MVI bill lines, 16 Dec: 20 decisions before it was split).
- Produces the tracker (each Part "no key yet"), the guide file and the Jira epic. Part stories are created when session 2 approves their text (MAIN-224).
- **Every Part is investigated in full before session 2 ends** (last epic took 12 sessions as each Part re-asked, 30 Dec). On its turn a Part only re-checks what earlier Parts changed (11).
- **The lead** checks every task a helper was given against git, not just its report (21 Dec); re-reads the guide before each update and adds lines rather than replacing them; keeps the misses list as they happen.

### Release stages (every Part, or one release)

**5 Investigate** (helpers; the lead checks)
- Search Jira and recent chats before answering what something should do (MAIN-233).
- Size the data on prod and staging; get every figure for a ticket two independent ways (MAIN-152: "1,208" was 1).
- For every value the work changes, list: each table it is written to, with its constraints and triggers; each screen and function that can change it; each place it is shown; each figure worked out from it, such as GST split, rates and rounding (MAIN-226, MAIN-245 → 246).
- For every role but exec: what it can read, on screen and through the API (MAIN-225 → 228).
- Removing a way to enter something: list everything that reads it (MAIN-214 → 216). Removing something shown: say what shows instead (MAIN-235).
- Verify in the database, never by reading code alone; fix a broken connection first (MAIN-72/73).

**6 Ticket**
- A Story (or a two-layer Bug, §8) with acceptance criteria, stating findings, not open questions.
- **Every decision is asked once, all together,** as a comment on its screen: a user-story heading, the business situation with real names and figures, where it happens by on-screen labels, what happens today, the options and a recommendation (MAIN-240, MAIN-249). Only real either/or choices are asked; defaults are stated.
- Every promise that something is recorded says where it's seen; every message says who sees it (public pages too); every refusal has its wording (MAIN-222).
- Every control promised on an existing screen is confirmed to exist there (MAIN-223).
- The full text is shown before any Jira create or edit; "make a ticket" is not approval of its text (MAIN-224). Verify a key against Jira before quoting it.

**7 Design**
- For each screen: who uses it and where; recommend phone or desk; the owner confirms. Desk-only screens need no phone check (MAIN-177).
- Mock an existing screen from a screenshot of the live one, marking only what's new; full pages in flow order, in read-only and edit states (MAIN-222).
- A question about screen behaviour shows each option drawn. Before changing what a list shows, say what the screen is for and where its rows come from (MAIN-237).
- Check mockups against the acceptance criteria: sizes, wording, tables that fit (MAIN-221). An answer about one sketch applies to that sketch only.
- **Principles:** the smoothest, most mistake-proof flow. A confirmed figure never moves on its own: show "changed since …" and refuse the final step until it's reconfirmed (MAIN-248). Super admin can always do everything. A ledger export is a bank statement: opening and closing balance, oldest first, filters ignored (MAIN-186).

**8 Plan**
- Build steps with **every write itemised:** files, migrations in order, config, memory. Approval covers only what's listed. A write the plan doesn't list is asked for first, with the exact change, what it affects and how to undo it (MAIN-72/73).
- When a criterion says a user's choice is matched or saved, say how it reaches the check or the save (MAIN-133).
- **Test data per criterion:**
  - staging has it, made through the app's own flows, finishing what they leave open (MAIN-221);
  - the rule that decides the tested attribute is checked (MAIN-222, JC 23);
  - each named record opens and goes through the flow (MAIN-240);
  - each named flow's control is enabled and its data is present (MAIN-247).
- **Access list** for the start of session 2: every login in order, the phone-width method, every download, and the schema-hook permission. It also warns that switching logins on the staging site signs the owner out there (MAIN-223, MAIN-249, MAIN-234).
- **Role walk-through:** a helper steps through the planned screens as each role, doing the real job end to end and then a typical mistake. Anything they'd get stuck on becomes a question, or the plan is fixed (owner, 30 Dec).
- **Build-readiness check:** a fresh helper that hasn't seen the investigation reads each Part's ticket, screens and plan cold and lists anything a builder would have to guess. Repeat until there are none (owner, 30 Dec).
- **Tidy item:** every 10th PR carries one small cleanup labelled `tidy` as its own commit (100-PR retro).
- → **Session 2 ends:** stories created in Jira (Backlog).

> **Gate:** no code edit, migration, data change or commit without a ticket key and an approved plan. Work that grows out of a conversation, or a follow-up to a shipped ticket, gets its own ticket first (MAIN-198).

**9 Build** (one helper per Part, in its own worktree, R1)
- The ticket moves to **WIP** when its build starts. Branch named after the ticket, from `origin/main`.
- **Until its turn on staging,** nothing of the Part reaches staging:
  - its migrations sit in `supabase/migrations-draft/`, which CI ignores;
  - commits skip the schema hook (`--no-verify`), because the hook rebuilds `docs/schema.sql` and `database.types.ts` from live staging and would copy another Part's changes in (MAIN-167 carried MAIN-159's schema, 25 Nov).
- Database work follows the DB workflow below.
- Never stash or restore; read `git status` before every commit; never chain a check and the edit it guards (MAIN-196, MAIN-223, MAIN-226).
- Every bug fix gets a regression test; tests mock `src/lib/supabase` (MAIN-84).
- Anything the plan doesn't cover, a departure from the ticket included: stop that Part, raise one comment, and correct the ticket once it's answered (MAIN-249).
- Finish by checking the build against the ticket, sentence by sentence (MAIN-216).

**DB workflow**
1. Write the migration. Before the Part's turn it goes in `supabase/migrations-draft/`; on its turn it moves to `supabase/migrations/` under the version it is applied with (R7). That file is the source of truth.
2. **Preview** on staging inside `BEGIN; … ROLLBACK;`. This is allowed before the turn.
   - Check the rows the change itself touched; 0 rows is not a test (MAIN-247).
   - SQL containing `DROP` or `DELETE` anywhere goes through psql, not the MCP (R2).
   - Time a per-row list function on the heaviest role's whole-year list (MAIN-225).
   - Write output straight to a file; never retype it (MAIN-227).
   - Check real column names in `docs/schema.sql` before any ad-hoc SQL.
3. **Apply** only on the Part's turn, through `apply_migration` or psql. Never use `execute_sql` for schema.
4. **Push** that migration alone to staging, one at a time, and wait for its deploy before the next (MAIN-177, MAIN-218, MAIN-238).
5. `npm run schema:dump`.
- Also:
  - a new `NOT NULL` column has a `DEFAULT`;
  - never rename a table on staging before prod;
  - trace which existing refusal fires first (MAIN-240);
  - a migration needing a new page value ships with the page (MAIN-240);
  - skip triggers in a backfill by disabling those exact triggers.

**10 Test** (localhost; the helper, checked by the lead)
- **When:** localhost uses the staging database. A Part with database changes is tested on its turn, after they're applied; one without can be tested while it waits.
- Test every acceptance criterion, and every screen, popup and export the change touches, as each role it serves, against the mockup (MAIN-196, MAIN-223).
- **Read every word:** headings, notes, hints, tooltips, empty states, errors, confirms. Search the app for text describing the rule changed or something no longer possible (MAIN-178, MAIN-235). Explain on screen any two figures that may legitimately differ.
- Type into every new box both ways; retype mid-value; try long values; trigger every refusal and message (MAIN-234). Use every control on each kind of saved record (MAIN-237).
- Phone width first for phone screens (resize; if it won't shrink, the lead asks the owner).
- **Save through the app, to the end.** A rolled-back SQL preview is not a test of a screen. Never ask about cleaning up test data.
- **Sign-ins:**
  - approved logins only;
  - clear, type and read back both boxes, then confirm the signed-in name on screen;
  - wait for "Loading…" to clear;
  - close every tab opened.

  The browser is shared by every chat: take it in the staging queue, one helper at a time, each worktree on its own port. After a disconnect, reload the window and restart the dev server (R5).
- Say before running it if a test will use a record or login the plan didn't name (MAIN-241), and right before switching logins on the staging site (MAIN-234).
- End with everything not tested, and why.

**11 Staging** (lead chat; one Part at a time across every chat and path, by the staging queue; 100-PR retro)

```mermaid
flowchart TB
  A["Part's turn in the staging queue"] --> B["Bring the branch up to date with main"]
  B --> C["Re-check findings and test records<br/>against what earlier Parts changed"]
  C --> D["Apply each migration, push it alone,<br/>wait for its deploy"]
  D --> E["Rebuild and commit the schema files"]
  E --> F["10 Test on localhost, if it waited"]
  F --> G["Push the rest; CI green;<br/>ticket to Pushed to Staging"]
  G --> H["Test board ready → Session 3"]
  classDef you fill:#b8f5d0,stroke:#0b0b0b,color:#0b0b0b
  class H you
```

- Anything the re-check finds changed is one comment before going on.
- Tests run as CI runs them (R3); wait for CI before the PR (MAIN-84, MAIN-163).
- **Test board:** a test record covering every screen, box and message the change touches, plus a checklist (MAIN-248).
- Each find is sized (§4), answered in its thread, and either fixed in this PR or filed as a Bug in Backlog. Count the finds for the PR.

**12 Release**
- Before opening the PR, and again before the merge: `git log origin/main..origin/staging` and each commit's ticket. Flag anything that isn't this Part's or isn't finished (PR #82). Confirm a PR is open before adding to it (PR #105).
- PR description: the tickets; a checklist for anything irreversible; staging finds (count plus one line each), tests added, fix commits.
- **The owner merges** (§7).
- **After "merged"** (a bare "merged" with no PR of Claude's in view: ask which PR):
  1. confirm `gh pr view` says MERGED, as its own step (PR #81);
  2. move the ticket to **Pushed to Prod** and the tracker row to Shipped;
  3. check the prod deploy;
  4. reset staging (R4), remove the worktree, and hand the staging queue to the next.

**13 Retro**
- From the misses list: every mistake, delay or miss, why, and what prevents it, even when it went well. Offer every rule, memory and ticket update in one message → **Close**.
- A Playbook change gets its own commit, titled with the stage, e.g. "docs: Playbook 10 Test — …" (MAIN-217).
- **Every 20 PRs, a Playbook review:** merge or retire lines, in its own commit. At the same time, the **code-map check:** propose a code map if app code (`src/**/*.js(x)`) passes 100,000 lines (56,468 on 30 Dec), or if 2 or more staging finds in those 20 PRs came from a place the investigation missed (MAIN-226, MAIN-246).
- **Every 100 PRs:** a Stop / Continue / Start retrospective.

## 7. Ground rules

- Name features by on-screen labels, never by tables or functions.
- Explain a bug as the user's journey: who, what they expected, what happened. Causes come after.
- Cite a ticket as its key and title; say plainly when a draft has no key.
- Anything to paste goes in a code block, wrapped at about 80 characters.
- An interruption is not a request to be brief.
- **A bug is any gap between what users expect and what the app does,** even when the app matches its ticket. It is never "by design" (MAIN-231, MAIN-232).
- **Safety:**
  - prod is read-only for Claude (queries only);
  - changes reach prod only through a merged PR;
  - Claude never merges or pushes to main.

## 8. Jira

| Type | For | Created |
|---|---|---|
| Epic | an epic | 4 Roadmap |
| Story | a Part or one release | when session 2 approves its text |
| Bug | any gap; two layers: **Report** (summary, environment, steps, expected, actual, impact, evidence), then **Investigation** (root cause with confidence, what it isn't, fix direction, acceptance criteria) | 6 Ticket or 11 Staging |
| Task | a `tidy` item or process work | any time |

- **Statuses** (transition id):
  - Backlog 11 → WIP 31 (build starts) → Pushed to Staging 41 → Pushed to Prod 51;
  - **Won't Do** 2, from any status;
  - TBD 21 is not used.

  A status move needs no proofread; any text does.
- **Introduced in** (Bug field `customfield_10293`): the causing ticket's key, or several keys; `unknown`; or `pre-jira` for code from before July 2026.
- **A ticket we won't build** is never deleted. Comment "Won't Do: <reason>", naming any change that still ships, then move it to Won't Do (owner, 30 Dec).
- **Other conventions:**
  - Markdown descriptions, never wiki markup;
  - screenshots go to the Drive shared drive "JIRA by Attlasian" and are linked, never attached;
  - labels `security` and `tidy`;
  - cloudId `564dc58b-8609-4cba-83b8-3c5d53705789`.

## 9. Recipes (for Claude)

- **R1 New worktree:**
  1. `git worktree add ../nvs-<ticket> -b <ticket> origin/main`.
  2. Copy `.env.local` in. It isn't in git, and the app, psql and the commit hook all need it.
  3. `npm install`, then `npm run dev -- --port <n>`.
  4. Note the worktree in the guide file.

  Nothing is committed in the shared main folder.
- **R2 psql on staging:** `DATABASE_URL` from `.env.local`; psql at `/opt/homebrew/opt/libpq/bin/`. Preview: a `DO` block ending `RAISE EXCEPTION 'REPORT …'`. Apply: the SQL, then `INSERT INTO supabase_migrations.schema_migrations (version, name)` with the version used in the file name. `session_replication_role` is denied.
- **R3 Tests as CI:** `VITE_SUPABASE_URL= VITE_SUPABASE_ANON_KEY= TZ=UTC npx vitest run` (not `env -u`), then `gh run watch <id> --exit-status`.
- **R4 Reset staging after a merge:**
  1. `git fetch origin`, then `git diff origin/main origin/staging`. If it isn't empty, stop: list the commits and their tickets, and ask.
  2. `git push --force-with-lease=staging:<old sha> origin origin/main:staging`.
  3. `git worktree remove ../nvs-<ticket>`.
- **R5 Browser:**
  - the approved logins live in the test-logins memory, not git;
  - the autofill check;
  - phone width;
  - after a Chrome tools disconnect, reload the window and restart `npm run dev`.
- **R6 Troubleshooting:**
  - `supabase db push` history error → `migration repair`;
  - CI "FGA Authentication Error" 500 → re-run first;
  - an edge function says "Unauthorized" while the app looks signed in → check `auth.sessions`;
  - MCP missing → `claude mcp list`, then `settings.local.json`.
- **R7 A Part's turn:**
  1. In its worktree: `git fetch origin && git rebase origin/main`; settle any clash; run R3.
  2. For each draft migration, in order:
     - pick its version (a timestamp now, newer than every applied one) and apply it under that version (R2, or `apply_migration` and then rename to the version recorded);
     - in a detached checkout of `origin/staging`, write it to `supabase/migrations/<version>_<name>.sql`, commit it alone, `git push origin HEAD:staging`, and wait for the deploy.
  3. Back on the Part's branch: delete the draft files, `git rebase origin/staging`, `npm run schema:dump`, and commit the schema files.
  4. Test (10) if it waited.
  5. `git push origin HEAD:staging`. CI deploys any changed edge functions.

## 10. Decisions behind this Playbook

| Decision | Settled |
|---|---|
| One lead chat, helpers in worktrees, a canvas per epic, replacing the coordinating chat and Part chats | owner, 30 Dec |
| Pilot on Inspections, Tasks and Service Schedule, then a Playbook review from what it teaches | owner, 31 Dec |
| Stage names 1 Discover … 13 Retro, with "3 Sign-off" | owner, 31 Dec |
| One Part on staging at a time | owner, 31 Dec |
| A `tidy` item in every 10th PR, starting with PR #120 (#110 is this Playbook's own docs PR) | owner, 31 Dec |
| Measures in every PR description | owner, 31 Dec |
| Won't Do status with a reason comment | owner, 30 Dec |
| "Introduced in" as a Bug field | owner, 26 Dec |
| Claude's process memory notes are kept for now, and re-checked against this Playbook at its first review | owner, 31 Dec |
| Stage skills (`/ticket`, `/plan` …) are added in a follow-up commit | owner, 31 Dec |

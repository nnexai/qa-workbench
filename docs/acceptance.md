# Turn a ticket into a test

Open **Test a requirement → Local project**, choose a [registered project](projects.md) and paste the ticket. Put each requirement on its own line. Keep background above **Acceptance criteria**. An **Additional acceptance criterion** heading extends an existing list, including earlier numbered items.

## Review the proposed evidence

Try this example with the [Onlink V profile](../examples/projects/onlink/README.md). For the CLI commands below, register it with the ID `onlink` or substitute your own ID.

```md
# Publish the Westbay night ferry
- The Market Steps booth stays closed until publication.
- A stranger can dial the Meridian Hotel through the booth without refreshing.
- Each operator receives 340 CR. The passenger gets no payment or private callback.
```

In a fresh project all three criteria start unassigned. The optional `ferry` journey appears beside each one. Read its expected outcome and [check the actual steps](../examples/projects/onlink/ferry.mjs) before using it.

1. Choose **Assign one check to several criteria**. A shared top suggestion can fill the picker. No boxes start checked.
2. Select the criteria this journey verifies. Here **Select unassigned** picks all three.
3. Choose **Assign to 3 criteria**. Review the revision and the single selected check before queuing.

Existing assignments stay in place. Once every pasted criterion has a link, suggested defaults drop out. Extra checks you deliberately selected stay in the run. Updating an earlier request keeps its original checks.

**Watch for opposite outcomes.** A Factory ticket could ask for dates in ascending order. The `desk/dates` case verifies that the Desk labels a reversed sample **Failed**. Even a passing case would leave the actual export order in question. Leave a criterion unassigned until a check measures it.

## Preview from the command line

Save the example as `ticket.md`. These commands inspect the ticket without executing the project.

```sh
qa work draft onlink --requirement ticket.md --json
qa work plan onlink --requirement ticket.md --json
```

Read each draft mapping's `basis`, `suggestions` and matching words in `hits`. The plan shows the revision, selected checks and `gaps`. Keywords can narrow the default checks. They never assign proof. Selecting a check with `--checks` alone also leaves the criteria unassigned.

For the reviewed example, prefix each criterion with `[ferry]` and preview again.

```sh
qa work plan onlink --requirement - --json <<'EOF'
# Publish the Westbay night ferry
- [ferry] The Market Steps booth stays closed until publication.
- [ferry] A stranger can dial the Meridian Hotel through the booth without refreshing.
- [ferry] Each operator receives 340 CR. The passenger gets no payment or private callback.
EOF
```

The plan should have one check and no gaps. To run it, use the same reviewed input with `qa work run` and the plan's `--expect HASH`. See [work requests and receipts](projects.md#use-a-ticket-or-agreement).

Use `[check/case]` for a named test or `[check/case,other]` when both must pass. An exact, unique check or case title also assigns evidence. One final period after a letter or digit is optional. Case, numbers, qualifiers and question marks still matter. Colliding titles need an explicit assignment.

Links written into the ticket carry a lock in the editor. You can add evidence to those criteria. To change a bracketed link, edit the original text in a new request. If a replacement profile lacks a required check, the revision stays blocked.

Workbench can reuse reviewed links for the identical brief and ordered criteria under the same installed profile. It checks the prior evidence and verdict again. A new measurement still has to pass.

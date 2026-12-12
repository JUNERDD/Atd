---
name: gws-sheets
description: 'Read, append, compare, back up, and automate Google Sheets spreadsheets, trackers, and structured reports.'
---

# sheets (v4)

> **PREREQUISITE:** Read `../gws-shared/SKILL.md` for auth, global flags, and security rules. If missing, run `gws generate-skills` to create it.

```bash
gws sheets <resource> <method> [flags]
```

## Helper Commands

| Command                                      | Description                    |
| -------------------------------------------- | ------------------------------ |
| [`+append`](references/gws-sheets-append.md) | Append a row to a spreadsheet  |
| [`+read`](references/gws-sheets-read.md)     | Read values from a spreadsheet |

## API Resources

### spreadsheets

- `batchUpdate` — Applies one or more updates to the spreadsheet. Each request is validated before being applied. If any request is not valid then the entire request will fail and nothing will be applied. Some requests have replies to give you some information about how they are applied. The replies will mirror the requests. For example, if you applied 4 updates and the 3rd one had a reply, then the response will have 2 empty replies, the actual reply, and another empty reply, in that order.
- `create` — Creates a spreadsheet, returning the newly created spreadsheet.
- `get` — Returns the spreadsheet at the given ID. The caller must specify the spreadsheet ID. By default, data within grids is not returned. You can include grid data in one of 2 ways: * Specify a [field mask](https://developers.google.com/workspace/sheets/api/guides/field-masks) listing your desired fields using the `fields` URL parameter in HTTP * Set the includeGridData URL parameter to true.
- `getByDataFilter` — Returns the spreadsheet at the given ID. The caller must specify the spreadsheet ID. For more information, see [Read, write, and search metadata](https://developers.google.com/workspace/sheets/api/guides/metadata). This method differs from GetSpreadsheet in that it allows selecting which subsets of spreadsheet data to return by specifying a dataFilters parameter. Multiple DataFilters can be specified.
- `developerMetadata` — Operations on the 'developerMetadata' resource
- `sheets` — Operations on the 'sheets' resource
- `values` — Operations on the 'values' resource

## Discovering Commands

Before calling any API method, inspect it:

```bash
# Browse resources and methods
gws sheets --help

# Inspect a method's required params, types, and defaults
gws schema sheets.<resource>.<method>
```

Use `gws schema` output to build your `--params` and `--json` flags.

## Bundled References

Read the matching reference file on demand for detailed upstream guidance:

- [`references/gws-sheets-append.md`](references/gws-sheets-append.md) — Google Sheets: Append a row to a spreadsheet.
- [`references/gws-sheets-read.md`](references/gws-sheets-read.md) — Google Sheets: Read values from a spreadsheet.
- [`references/recipe-backup-sheet-as-csv.md`](references/recipe-backup-sheet-as-csv.md) — Export a Google Sheets spreadsheet as a CSV file for local backup or processing.
- [`references/recipe-compare-sheet-tabs.md`](references/recipe-compare-sheet-tabs.md) — Read data from two tabs in a Google Sheet to compare and identify differences.
- [`references/recipe-copy-sheet-for-new-month.md`](references/recipe-copy-sheet-for-new-month.md) — Duplicate a Google Sheets template tab for a new month of tracking.
- [`references/recipe-create-expense-tracker.md`](references/recipe-create-expense-tracker.md) — Set up a Google Sheets spreadsheet for tracking expenses with headers and initial entries.
- [`references/recipe-generate-report-from-sheet.md`](references/recipe-generate-report-from-sheet.md) — Read data from a Google Sheet and create a formatted Google Docs report.
- [`references/recipe-log-deal-update.md`](references/recipe-log-deal-update.md) — Append a deal status update to a Google Sheets sales tracking spreadsheet.
- [`references/recipe-sync-contacts-to-sheet.md`](references/recipe-sync-contacts-to-sheet.md) — Export Google Contacts directory to a Google Sheets spreadsheet.

---

_Adapted from googleworkspace/cli (Apache-2.0 License)._

# Garden City — interface rules

Non-negotiable. A page that breaks these is not done, however correct its logic.

## Tokens
Green #086639 · deep green #053B22 · blue #1A5FA8 · orange #C2600C · amber #8A5A00
· red #B12121 (destructive only) · ink #141917 / #4A524E / #767E7A
· borders #E3E6E4 · inner rules #EEF0EF · page #F7F8F7 · panels #FFF · radius 10px
IBM Plex Sans everywhere. Money and all figures: Plex Sans with
font-variant-numeric: tabular-nums. Plex Mono ONLY for hospital numbers, receipt
numbers, emails and timestamps. Never money in Plex Mono — ₦ renders badly in it.

## Layout
1. A panel header is ONE row: title left, controls right. Never give the title its
   own narrow column — it will wrap "All Accounts" onto two lines.
2. Explanatory prose does not sit in a sidebar column. One line under the title, or
   a tooltip, or delete it.
3. Nothing overflows its container. Test every page at 1280, 1440 and 1920. A search
   box clipped by a panel edge is a bug, not a small thing.
4. Lists of records are TABLES, not stacked cards. 44px rows, 13px text, 9px padding.
   A card per record wastes 150px each and shows three where twelve fit.
5. Section spacing 16px. Panel padding 14–18px. Not 24–32px.
18. A dialog never grows past the window. max-height: min(90vh, 640px), header and
    footer pinned with flex:none, body scrolls. Test every dialog at 768px window
    height — if a button is off-screen there, it is broken.
19. In a table, exactly one column may shrink — normally the name. Give action
    columns width:1% + nowrap, give a status column a fixed width sized to its
    longest real value, and let the name truncate. A table never overflows its
    panel, and an action button is never covered or clipped. (In code: `col-fit`,
    `col-status`, `col-name` in globals.css.)
20. No table scrolls horizontally, ever. Exactly one column may shrink; everything
    else takes width:1% + nowrap; row actions beyond one button go in a ⋮ menu.
    Verify at 1280px before calling a page done.

## Numbers and empty states
6. Thousands separators, two decimals, negatives in brackets, right-aligned,
   tabular-nums. Always.
7. NEVER render a grid of zeros. A panel with no data shows one line of text saying
   so. Never zeros AND a message saying there is no data — pick one.
8. A zero is grey and lighter weight, so it reads as absence rather than a result.

## Buttons
9. One primary action per screen or dialog, in brand green. Everything else is a
   bordered white button.
10. Destructive actions are never a red button repeated on every row. Put them behind
    a ⋮ menu, and confirm.
11. A disabled button looks disabled — #E3E6E4 on #A7AFAB. Never a pale version of
    the enabled colour; it reads as broken.

## Choices
12. More than four options, or any label of two words, does not go in a segmented
    control — it wraps and goes ragged. Use a vertical list with a one-line
    description per option. The description is what the user needs while choosing.
13. Filter chips scroll sideways (overflow-x:auto, scrollbar hidden) rather than wrap.

## Charts
14. Three colours only: #086639, #1A5FA8, #C2600C. Bars for daily values, never a
    line with point markers. No inline series labels on the plot — they collide. The
    legend goes in the panel header and names only series actually drawn.
15. Three gridlines. Four x-labels maximum, never one per day.

## Density target
16. A list page shows at least 10 records above the fold at 1440×900. If it shows
    fewer, the rows are too tall.
17. A detail page's key figures are visible without scrolling.

## Before you say a page is done
- Screenshot it at 1440×900 and look at it.
- Screenshot it with EMPTY data and look at it. The empty state is the one that
  always ships broken.
- Confirm no text is clipped, wrapped mid-word, or overlapping, at 1280 and 1920.

# design/

The spacing and sizing this product is built from, and the components that apply it.

Before this there were eleven pixel values doing the work of six -- 2, 4, 5, 6, 8, 10, 12, 16,
20 and 30 for gaps alone -- each chosen a component at a time. None of them was wrong on its
own, which is exactly why it happened: the result was two panes almost aligned and a dialog
whose columns were almost in step.

## The scale

`tokens.css` is the whole of it, as CSS custom properties on `:root`. Six steps of space, three
control heights, four widths, each with a line saying what it is for. Arithmetic is
`calc(var(--dev-space-4) * 2)`; there is deliberately no SCSS copy of the numbers, because two
definitions of one scale is the problem the file exists to end.

It is plain CSS imported from `tokens.ts` rather than SCSS `@use`d from a component. The shell
prepends its own SCSS to every component stylesheet through `additionalData`, so a `@use`
written in one is never the first rule in the sheet and sass refuses it.

The middle of the scale is 10px, which is Rancher's own `$space-s`. This product renders inside
Rancher's chrome, and a rhythm of its own would read as a mistake beside the header and nav it
sits between.

## The components

| Component | For |
| --- | --- |
| `Stack` | things in a column, one gap apart |
| `Row` | things in a line, one gap apart, with an alignment |
| `Card` | a box: the border, corner, inset and surface; `interactive` and `selected` for an option card |
| `Section` | a heading and what it heads: a title or a small caption, boxed, folding, a link, or a strip |
| `PageHeader` | a page's h1, the line about it beside the title, and its actions at the far end |
| `Page` | the frame a page sits in: the inset, its own scrolling, and the PageHeader |

Stack and Row exist because `display: flex` is not the hard part. Writing it in thirty
components means choosing the gap thirty times, and the gap is the thing that was never the same
twice. Here it is a step on the scale, so the only gaps that exist are the ones on it.

The other four exist for the same reason one level up. There were seven boxes with a title row,
about twenty headings at anything from 10px to 18px, and four pages drawing their own header
three different ways; each was a reasonable choice where it was made, and together they were a
product whose parts almost agreed. So a heading is a `Section`, a box is a `Card`, and a page is
a `Page`, and the choices left are the props:

```vue
<Section boxed collapsible v-model:open="showTeam" title="Team" icon="icon-user" :meta="teamMeta">
  ...the fields, drawn only while it is open
</Section>

<Section variant="label" level="4" title="Colour">
  <ColorPicker ... />
</Section>

<Card as="button" row interactive :selected="picked === row.id" @click="pick(row)">...</Card>
```

A Section's head is a div and never a `<header>`: Rancher styles every bare HEADER as a 48px
grid, which is how two of the old boxes were 48px tall at the top for no reason anybody chose.

Stack and Row also carry a fix for a bug this codebase hit twice. A `fill` Stack sets `min-height: 0`
and `Row` sets `min-width: 0`, because a flex child's default is to shrink to its content: without
them a fixed-height row gets squeezed and a long name makes its container wider than the page.
Both took a measurement to find, and neither is obvious from reading the markup.

Only a `fill` Stack, because the opposite bug is as easy to hit. A Stack that may be shorter than
its contents is one whose contents draw over whatever follows it, and in a column of bounded
height (a dialog's body, a pane) every Stack was: a pull request's description sat on its own
comments. A Stack that does not fill is as tall as what it holds; one that fills is the one with
something inside it that scrolls.

## Using them

```vue
<Row gap="4">
  <span>This workspace is stopped.</span>
  <RcButton>Start it</RcButton>
</Row>
```

A raw `padding: 10px` is not a crime, but it should be `var(--dev-space-4)`, and if it is a gap
between two elements it should probably be a `Stack` or a `Row`. In the same way, an `h3` with
a class of its own, or a `div` with `border: 1px solid var(--border)`, is a `Section` or a `Card`
waiting to happen.

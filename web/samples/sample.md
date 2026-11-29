---
title: Zettelblock feature tour
tags: [markdown, editor, demo]
aliases:
  - Tour
  - Sample
created: 2026-10-28
draft: false
rating: 4
---

# Zettelblock feature tour

This page shows every feature of the live preview. Click into a line to see its markdown. Click away and the line renders again. The quick brown fox jumps over the lazy dog.

## Inline formatting

Text can be **bold**, *italic*, ***bold and italic***, ~~struck through~~, ==highlighted==, or `inline code`. Escaped characters such as \*not italic\* show without the backslash.

A [markdown link](https://example.org "Example") opens in the browser. A [relative link](notes.md) opens a tab. An [anchor link](#Tables) scrolls to a heading. A bare URL works too: https://example.com and <https://codemirror.net>.

Wikilinks: [[notes]], [[notes|an alias]], [[notes#Second tab]], and [[#Math]] in this file.

### Heading level 3
#### Heading level 4
##### Heading level 5
###### Heading level 6

Setext heading
--------------

## Lists

- A bullet item
- A second item with **bold** text
  - A nested item
    - A deeper item
- Back to the top level

1. First ordered item
2. Second ordered item
   1. Nested ordered item

- [ ] An open task
- [x] A done task
- [ ] Click a box to toggle it

## Block quotes and callouts

> A plain block quote.
> It has two lines.

> [!note]
> A note callout with the default title.

> [!tip] Custom title with *emphasis*
> Callouts render with a colored box and an icon.
> The body can hold **inline formatting** and [[wikilinks]].

> [!warning]- Folded warning (click the chevron)
> This body is hidden until you expand it.
> It has two lines.

> [!success]+ Open by default, foldable
> The plus sign makes the callout foldable and open.

> [!danger] Danger
> Something can go wrong here.

> [!question] Why?
> Because the agents write while you read.

> [!quote] Quote
> Simple is better than complex.

> [!abstract] Abstract
> A summary callout.

> [!info] Info
> An info callout.

> [!todo] Todo
> A todo callout.

> [!failure] Failure
> A failure callout.

> [!bug] Bug
> A bug callout.

> [!example] Example
> An example callout.

## Tables

| Feature | Status | Notes |
|:--------|:------:|------:|
| Tables | done | Click a cell to edit |
| **Bold** in cells | done | `code` too |
| Links | done | [[notes]] and [site](https://example.com) |
| Math | done | $e^{i\pi} + 1 = 0$ |

### Wide table

This table is wider than a narrow column. It scrolls sideways inside its own box.

| Plant | Description | Bed | Sown | Harvest | Water | Notes for the season |
|---|---|---|---|---|---|---|
| Tomatoes | Tall plants on stakes along the south fence, one row of red and one of yellow | Bed 1 | March | August | Daily | Pinch out the side shoots every week and tie the stems as they grow |
| Beans | Climbing beans on a frame of six poles, with marigolds in between | Bed 2 | May | July | Twice a week | `pole\|frame` and **bold** text in one cell |
| Lettuce | Two kinds in short rows, a new row every three weeks for a steady supply | Bed 3 | April | June | Daily in summer | Shade cloth on hot afternoons, slug traps at the edges |

## Code

```ts
// A TypeScript sample with syntax colors.
interface Point {
  x: number;
  y: number;
}

export function distance(a: Point, b: Point): number {
  const dx = a.x - b.x;
  return Math.sqrt(dx * dx + (a.y - b.y) ** 2);
}
```

```python
def greet(name: str) -> str:
    """Return a greeting."""
    return f"Hello, {name}!"
```

```
A block with no language.
```

## Math

Inline math: $a^2 + b^2 = c^2$ and $\sum_{k=1}^{n} k = \frac{n(n+1)}{2}$. Prices such as $5 and $10 stay plain text.

$$
\int_0^\infty e^{-x^2}\,dx = \frac{\sqrt{\pi}}{2}
$$

$$\nabla \cdot \mathbf{E} = \frac{\rho}{\varepsilon_0}$$

## Images

![A small diagram|320](diagram.svg)

![[diagram.svg|200]]

![Missing image](does-not-exist.png)

## Spelling

This paragraph has some deliberate mistakes for the spell checker: teh wrold, recieve, and seperate. A [lable in a link](https://example.com) and `wrold` in code are fine, and so is [[notes|an alias]].

Dieser Absatz hat auch zwei Fehlre: das ist nciht gut, vielleict morgen. Die Wörter mit Rechtschreibung und Tippfeler.

| Word | Note |
|---|---|
| Somthing | A mistake in a table cell |
| `quikc` | Code in a cell is not checked |

---

## Long section for scroll tests

Paragraph 1. Lorem ipsum dolor sit amet, consectetur adipiscing elit. Integer posuere erat a ante venenatis dapibus posuere velit aliquet.

Paragraph 2. Cras mattis consectetur purus sit amet fermentum. Donec ullamcorper nulla non metus auctor fringilla.

Paragraph 3. Maecenas faucibus mollis interdum. Vestibulum id ligula porta felis euismod semper. Aenean lacinia bibendum nulla sed consectetur.

Paragraph 4. Nullam quis risus eget urna mollis ornare vel eu leo. Cum sociis natoque penatibus et magnis dis parturient montes.

Paragraph 5. Etiam porta sem malesuada magna mollis euismod. Sed posuere consectetur est at lobortis.

Paragraph 6. Praesent commodo cursus magna, vel scelerisque nisl consectetur et. Donec sed odio dui.

Paragraph 7. Vivamus sagittis lacus vel augue laoreet rutrum faucibus dolor auctor. Fusce dapibus, tellus ac cursus commodo.

Paragraph 8. Morbi leo risus, porta ac consectetur ac, vestibulum at eros. Duis mollis, est non commodo luctus.

Paragraph 9. Nisi erat porttitor ligula, eget lacinia odio sem nec elit. Aenean eu leo quam.

Paragraph 10. Pellentesque ornare sem lacinia quam venenatis vestibulum. Curabitur blandit tempus porttitor.

Paragraph 11. Integer posuere erat a ante venenatis dapibus posuere velit aliquet. Maecenas sed diam eget risus varius blandit.

Paragraph 12. Donec id elit non mi porta gravida at eget metus. Nulla vitae elit libero, a pharetra augue.

Paragraph 13. Sed posuere consectetur est at lobortis. Aenean lacinia bibendum nulla sed consectetur.

Paragraph 14. Cras justo odio, dapibus ac facilisis in, egestas eget quam. Vestibulum id ligula porta felis euismod semper.

Paragraph 15. The end of the long section.

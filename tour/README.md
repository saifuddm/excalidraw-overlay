# Doodlepin Tour

A guided tour drawn over any HTML page. The reader steps through captions while hand-drawn shapes point at the part of the page each step is about.

Add the tour script and the player to a page:

```html
<script type="application/doodlepin+json">
{
  "title": "How checkout works",
  "steps": [
    { "text": "Every order starts here.", "draw": [{ "shape": "circle", "target": "#cart" }] },
    { "text": "Payment hands off to the queue.", "draw": [{ "shape": "arrow", "from": "#pay", "to": "#queue" }] }
  ]
}
</script>
<script src="doodlepin-tour.js"></script>
```

Shapes are `circle`, `box`, `underline`, and `highlight`, each with a `target`, and `arrow`, with `from` and `to`. Targets are CSS selectors. When you write the page yourself, give the parts you point at `data-cue` attributes and target those, such as `[data-cue=retry]`. A target that matches nothing logs a warning and is skipped.

Readers move with Next and Back, the arrow keys, or the step dots, and close with Escape. Earlier steps' shapes stay on the page in gray.

`npm run build:tour` writes the player and the demo page, a tour of Doodlepin itself, to `release/tour/`. Open `release/tour/index.html` to try it.

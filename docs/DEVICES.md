# Every device

Nexus CRM has one version for phones, tablets, laptops and computers. Nothing is left out on a small screen; it is arranged in another way.

## What changes with the width

| Width | What it looks like |
|---|---|
| over 1100 px | Menu, work and settings side by side |
| 701 to 1100 px | In the builders the settings open beside the page, and a bar at the bottom holds the steps used most. The inbox shows the list and the conversation together. |
| up to 700 px | Tables turn into cards. In the builders the panels come up from the bottom as a sheet, and the page stays visible above it. |
| phone on its side | The bars become thin, so that there is room for the work |

Nothing has to be pushed sideways, from 320 px on. Only a few wide tables can be moved inside their own frame.

## Fingers

- Buttons are at least 40 px high on touch screens, small marks have a larger area around them, and fields do not make an iPhone zoom in.
- Hold an item for a moment to drag it: parts, layers, questions, steps, deals, appointments. At the edge the page rolls on by itself.
- Two fingers make the page in the builder larger or smaller. The button with the percent sign fits it to the screen again.
- The back button of the phone closes the sheet first and leaves the screen after that.

## Page builder and form builder

| What you want | Computer | Phone and tablet |
|---|---|---|
| Put something in | Drag it, or press **+** under the selected part, or press **/** and type | Press **+** or **Add** |
| Write | Click the text | Press the part, then the text. A bar with bold, italic, underline and link stands above the keyboard. |
| Width | Pull the right edge | The same with a finger |
| Space | Pull the lower edge; on a section also the upper one | The same |
| Questions and choices of a form | Click the question once, then write in it. Enter makes the next choice, Backspace in an empty one removes it. | The same |
| Order | Drag, or use the arrows | Hold and drag, or **Up** and **Down** |
| Look on one device only | Choose computer, tablet or phone at the top, then change | The same choice stands under **More** |

Every handle also listens to the arrow keys. Every change can be taken back.

## How this was checked

All 218 screens were opened at seven widths, from 320 to 1920 px, in a Chromium browser that acts as a touch device. The builders were used with simulated fingers at phone and tablet size. They were **not** tried on real iPhones, iPads or Android phones; do that before the first customers start.

## For developers

`web/js/fluid.js` and `web/css/fluid.css` hold the bar, the sheet, the zoom, dragging with fingers and the cards. `web/js/direct.js` and `web/css/direct.css` hold the handles, the **+** and writing in forms. A new builder needs an entry in `FLB` in `fluid.js`; `test/fluid.test.ts` checks that.

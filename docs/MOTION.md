# Motion

How things move in Nexus CRM. The look (colours, corners, spacing, letters) is still the one from `web/css/app.css`; motion only adds to it. It lives in `web/css/motion.css` and `web/js/motion.js`.

## Five rules
1. One kind of element has one movement, everywhere. A button never gets a second one.
2. Motion says something: where you are, what was pressed, what worked, what did not. Nothing moves only to be looked at.
3. Short. Small signs take 0.2 to 0.3 seconds, windows 0.3 to 0.5. Nobody waits for a movement; a click counts at once.
4. Colours, corners and shadows come from the tokens (`--pri`, `--ok`, `--bad`, `--r2`, `--sh`). The curves are `--mo-out`, `--mo-io`, `--mo-back` and `--mo-spring`.
5. Somebody who asked their device for less movement gets none: everything appears at once, and "hold" becomes a plain click.

## Which element has which movement
| Element | Movement |
| --- | --- |
| Every button | Ripple from the place that was pressed |
| Button that sends | Ring while it works, tick when the server said yes |
| Delete and other steps without a way back | Hold for 0.9 seconds, or press twice. A keyboard or screen reader presses once |
| Tabs, groups of choices, menus | One mark that slides to the new place |
| Bar at the bottom of the phone | The icon of the new place jumps once |
| Going to another screen | The screen stands there at once and comes to full strength in a tenth of a second. Nothing waits for a movement |
| Pictures that load late | From blurred to clear |
| Window in the middle | Springs up from what was pressed; slides up on a phone |
| Window at the side | Slides in |
| Small menu | Grows out of its button, lines one after the other |
| Search palette | Opens downwards |
| Wrong field | Shakes once; after it was put right and saved it shows a green tick |
| Password | Eye that opens; a new password also shows how strong it is |
| Code of 6 digits | Six boxes that fill. Anything else, such as a recovery code, turns it into a plain field |
| Field with a limit | Counter while you write |
| Light and dark | The sun turns into the moon, with a small jump |
| Search field | The glass makes room for the text; the search at the top gets a blue edge |
| Checkbox, round choice, switch | Tick is drawn, dot grows, switch springs |
| Short message | Tick is drawn. "Marked as won" also throws a few sparks |
| Copy | Its icon becomes a tick |
| Star, heart | Jumps once when it is turned on |
| Bell and numbers | The bell swings and the number pops when it grows |
| Bin | The lid opens under the mouse |
| Cards that open something | Rise 2 pixels under the mouse. Cards to read stay still |
| Cards on a board | Tilt while carried; the others glide aside |
| Conversation on a phone | Push it aside for Star and Archive |
| Lists of what happened, and news | Lines one after the other |
| Charts | Drawn once when the screen opens |
| Live, running, ringing | A quiet pulse |
| Parts that open and close | Grow (in browsers that can) |

## Public forms and pages
Forms use the same shake, ring and drawn tick; the stars burst. In the page builder a part can have one effect under the mouse (rises, light, shine, line around the edge) next to the movements it already had. There is a ring of progress around "Back to top", words that turn over, and the part "Pictures that stay". "Before and after" shows once by itself that it can be moved.

## Not used, on purpose
- Text that bends (Text Deformation): hard to read, and letters of Bangla, Arabic and Hindi break apart.
- Magnetic Cursor and Cursor Scale: they take the mouse away from people, do nothing on a phone, and get in the way of work.

## Adding something new
Use the class that is there (`btn`, `tabs`, `seg`, `pop`, `modal`, `deal`, ...) and the movement comes with it. Only a new kind of element needs a new line in the table above.

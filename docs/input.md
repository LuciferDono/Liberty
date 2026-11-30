# Keyboard and mouse

Keyboard and mouse play is on by default. The title reads gamepads (and
keyboards for text), so the keyboard and mouse act as one more pad. All
sources feed one virtual pad, so none of them disables another:

* a physical gamepad (XInput): buttons OR, triggers max; a stick it deflects
  past 0.2 takes that stick from the keyboard and mouse (priority);
* keyboard and mouse (below);
* scripted input for testing (`LIBERTY_AUTO_INPUT`, `LIBERTY_PRESS_FILE`,
  `LIBERTY_FAST_BOOT`, `LIBERTY_KEYS`): joins the same pad, by the old
  stand-in pad's table, whether or not a real pad is connected.

With `LIBERTY_KBM=0` the keyboard and mouse stop acting as a pad and the old
stand-in pad (W A S D / I J K L sticks, Enter, Backspace, X, Y) is back; a real
pad and the scripted input keep working.

## Mouse

Click in the window to capture the mouse: the cursor is hidden, held inside
the window, and raw motion (no pointer acceleration) turns the camera through
the right stick. The click that captures is not a shot. Pressing Alt, Alt-Tab,
or any loss of focus frees the mouse; a click captures it again. While the
mouse is free the window caption says so.

| Mouse | Pad |
|-------|-----|
| motion | right stick (a rate, back to rest when the mouse stops) |
| left button | RT |
| right button | LT |
| middle button | right stick click |
| wheel up / down | D-pad up / down |

Motion is counted on its own thread and read at each read of the title: the
title takes the stick as a turn rate, so the counts since its last read are
divided by the time since then, and the same hand movement turns the same
angle at any frame rate (spans up to 1 s). At the default sensitivity 2,000
counts per second is a full stick.

## Keys

After the usual open-world PC keys. The pad button the game sees is in the second column.

| Key | Pad | In the game (usual meaning) |
|-----|-----|-----|
| W A S D | left stick | move (on foot) |
| Mouse | right stick | look |
| Left mouse | RT | shoot / attack |
| Right mouse | LT | aim |
| Middle mouse | right stick click | |
| Left or Right Shift | A | sprint |
| E | A | interact; hold the right mouse button and press E for LT + A |
| Space | X | jump (in a vehicle: RB, handbrake) |
| X | X | the X button too (Space stays) |
| F | Y | enter or leave a vehicle |
| G | | switch between the on-foot and the vehicle layout (press it when you get in or out; the game does not tell us) |
| R | B | reload |
| Q | RB | cover |
| Tab | LB | weapon wheel |
| V | View | camera |
| Left or Right Ctrl | left stick click | stealth / crouch |
| C | right stick click | look behind |
| P | Menu | pause |
| Enter | A | accept in menus |
| Esc, Backspace | B | back in menus |
| Arrow keys | D-pad | phone and the like |
| Mouse wheel | D-pad up / down | |
| Z (held) | left stick at half | walk |
| Left or Right Alt | | free the mouse |

In the vehicle layout W is RT (throttle), S is LT (brake / reverse), A D steer and Space is RB (handbrake).
If W ever shoots on foot, the keys are in the vehicle layout: press G.

## Settings

Environment variables (they win over `[controls]` in `liberty.toml`):

| Variable | Effect |
|----------|--------|
| `LIBERTY_KBM=0` | no keyboard and mouse pad |
| `LIBERTY_MOUSE_SENS=<0.01 to 100>` | mouse sensitivity, 1.0 default |
| `LIBERTY_MOUSE_INVERT_Y=1` | invert vertical look |
| `LIBERTY_KEYMAP=<file>` | rebind keys from a text file |
| `LIBERTY_KBM_SCRIPT=<s>:<key>,...` | (diagnostics build) play keys and mouse motion |

`LIBERTY_KEYMAP` is one `key=button` per line, `#` starts a comment; a list
after `=` presses several outputs, nothing after `=` unbinds the key.
`[on_foot]` and `[vehicle]` lines choose a layout; bindings before the first
section go to both.

```
# keys.txt
Space = A
MouseLeft = RT
LShift =
[vehicle]
W = RT
```

Keys are `A`-`Z`, `0`-`9`, `F1`-`F24`, `Num0`-`Num9`, and names such as
`Space`, `Enter`, `Esc`, `Tab`, `Backspace`, `Up`, `LShift`, `LCtrl`, `LAlt`,
`MouseLeft`, `MouseRight`, `MouseMiddle`, `Mouse4`, `Mouse5`, `WheelUp`,
`WheelDown`. Outputs are `A B X Y LB RB LT RT LS RS View Menu DpadUp DpadDown
DpadLeft DpadRight LeftUp LeftDown LeftLeft LeftRight RightUp RightDown
RightLeft RightRight`, and the actions `Walk`, `ToggleVehicle`,
`ReleaseCursor`. A line that cannot be read is logged and skipped.

## Low frame rates

Keys and mouse buttons are sampled every 8 ms on a thread of their own, mouse
motion and the wheel as raw input messages arrive. A press stays down until the
title has read it once, and mouse motion adds up between reads, so a tap
shorter than a frame (frames can take 300 ms) is never lost. Scripted presses
are latched the same way.

The logic is in `crates/liberty-core/src/kbm.rs`, which is plain data and is
unit-tested on any host; `crates/liberty-hle/src/modules/gameinput.rs` feeds it
from the host.
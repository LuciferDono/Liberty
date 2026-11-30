// The two key layouts the engine plays (VICTORY_LAYOUT=liberty, or its own), for the Controls page.
// Both: the mouse aims and turns the camera; left button shoots, right button aims.

export const LIBERTY_KEYS: [string, string][] = [
  ["Move", "W A S D"],
  ["Shoot / aim", "Left mouse / right mouse"],
  ["Interact", "E (also Shift, Enter)"],
  ["Jump", "Space"],
  ["Enter or leave a vehicle", "F"],
  ["Reload / back", "R / Esc, Backspace"],
  ["Cover", "Q"],
  ["Weapon wheel", "Tab"],
  ["Camera", "V"],
  ["Crouch / look behind", "Ctrl / C, middle mouse"],
  ["Pause", "P"],
  ["Phone and menus", "Arrow keys"],
  ["Driving: throttle / brake / handbrake", "W / S / Space"],
  ["Aircraft: pitch / roll / yaw", "Numpad 8 5 / 4 6 / 7 9 (Num Lock on)"],
]

export const DEFAULT_KEYS: [string, string][] = [
  ["Move", "W A S D"],
  ["Shoot / aim", "Left mouse / right mouse"],
  ["Interact, jump", "Space, Enter"],
  ["Back, reload", "R, Backspace"],
  ["X / Y buttons", "X / Y"],
  ["Left / right bumper", "Q / E"],
  ["Sprint (left stick)", "Shift, F"],
  ["Right stick press", "Ctrl, H, middle mouse"],
  ["Pause / view", "Esc / Tab"],
  ["Phone and menus", "Arrow keys"],
  ["Driving: throttle / brake / handbrake", "W / S / E"],
  ["Driving: horn", "F"],
]

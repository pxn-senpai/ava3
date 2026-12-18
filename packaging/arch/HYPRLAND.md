# Push-to-talk on Hyprland (Omarchi)

On Wayland, ava cannot grab a key while another window has the focus.
Instead, Hyprland sends the key to ava with a command. ava must already be running.

Add this to `~/.config/hypr/bindings.conf` (change `F13` to the key you chose in ava's settings):

```
bind  = , F13, exec, ava --ptt-down
bindr = , F13, exec, ava --ptt-up
```

- `bind` runs when the key goes down, `bindr` when it goes up.
- If ava is not running, the command does nothing.
- Reload Hyprland after the change (`hyprctl reload`).

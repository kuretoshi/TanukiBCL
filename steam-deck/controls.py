"""Steam Game Mode window for the background BetterCrewLink process."""

import json
import os
import subprocess
import sys

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
gi.require_version("GdkX11", "3.0")
from gi.repository import Gdk, GdkX11, GLib, Gtk


class Controls:
    def __init__(self):
        self.input_buffer = b""
        self.pending_volume = None
        self.updating = False
        self.window = Gtk.Window(title="タヌキのベタクル")
        self.window.set_default_size(960, 600)
        self.window.set_focus_on_map(False)
        self.window.get_style_context().add_class("deck-controls")
        self.window.connect("destroy", Gtk.main_quit)

        layout = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=18)
        layout.set_border_width(36)
        self.window.add(layout)
        title = self.label("タヌキのベタクル")
        title.get_style_context().add_class("title")
        layout.pack_start(title, False, False, 0)
        self.status = self.label("音声の準備中")
        self.status.get_style_context().add_class("status")
        layout.pack_start(self.status, False, False, 0)

        buttons = Gtk.Box(spacing=12, homogeneous=True)
        layout.pack_start(buttons, False, False, 0)
        self.refresh = Gtk.Button(label="更新")
        self.refresh.set_tooltip_text("ボイスサーバーに再接続")
        self.refresh.connect("clicked", lambda _: print("refresh", flush=True))
        self.mute = Gtk.Button(label="ミュート")
        self.mute.connect("clicked", lambda _: print("mute", flush=True))
        settings = Gtk.ToggleButton(label="設定")
        for button in (self.refresh, self.mute, settings):
            buttons.pack_start(button, True, True, 0)
        self.refresh.set_sensitive(False)
        self.mute.set_sensitive(False)

        options = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=14)
        self.settings = Gtk.Revealer()
        self.settings.add(options)
        settings.connect("toggled", lambda button: self.settings.set_reveal_child(button.get_active()))
        layout.pack_start(self.settings, False, False, 0)

        self.volume = Gtk.Scale.new_with_range(Gtk.Orientation.HORIZONTAL, 0, 200, 1)
        self.volume.set_value_pos(Gtk.PositionType.RIGHT)
        self.volume.connect("format-value", lambda _, value: f"{value:.0f}%")
        self.volume.connect("value-changed", self.volume_changed)
        options.pack_start(self.setting_row("再生音量", self.volume), False, False, 0)
        self.position = Gtk.ComboBoxText()
        for value, label in (
            ("left", "左"),
            ("right", "右"),
            ("top", "上"),
            ("bottom_left", "左下"),
            ("left1", "左（小）"),
            ("right1", "右（小）"),
            ("hidden", "非表示"),
        ):
            self.position.append(value, label)
        self.position.connect("changed", self.position_changed)
        options.pack_start(self.setting_row("通話表示の位置", self.position), False, False, 0)
        self.compact = Gtk.Switch()
        self.compact.set_halign(Gtk.Align.END)
        self.compact.connect("notify::active", self.compact_changed)
        options.pack_start(self.setting_row("話しているときだけ表示", self.compact), False, False, 0)

        css = Gtk.CssProvider()
        css.load_from_data(b"""
            .deck-controls { background: #111923; color: #f3f6fa; }
            .deck-controls .title { font-size: 32px; font-weight: bold; }
            .deck-controls .status { color: #bacce1; }
            .deck-controls label { font-size: 19px; }
            .deck-controls button { min-height: 48px; }
            .deck-controls scale slider { min-width: 22px; min-height: 22px; }
        """)
        Gtk.StyleContext.add_provider_for_screen(
            self.window.get_screen(), css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
        )

    @staticmethod
    def label(text):
        label = Gtk.Label(label=text)
        label.set_xalign(0)
        return label

    def setting_row(self, label, control):
        row = Gtk.Box(spacing=18)
        title = self.label(label)
        title.set_mnemonic_widget(control)
        row.pack_start(title, False, False, 0)
        row.pack_start(control, True, True, 0)
        return row

    def volume_changed(self, _):
        if self.updating:
            return
        if self.pending_volume is not None:
            GLib.source_remove(self.pending_volume)
        self.pending_volume = GLib.timeout_add(160, self.send_volume)

    def send_volume(self):
        self.pending_volume = None
        print(f"volume {self.volume.get_value():.0f}", flush=True)
        return GLib.SOURCE_REMOVE

    def position_changed(self, combo):
        if not self.updating and combo.get_active_id():
            print(f"position {combo.get_active_id()}", flush=True)

    def compact_changed(self, toggle, _):
        if not self.updating:
            print(f"compact {str(toggle.get_active()).lower()}", flush=True)

    def read_state(self, fd, condition):
        if condition & (GLib.IO_HUP | GLib.IO_ERR):
            Gtk.main_quit()
            return GLib.SOURCE_REMOVE
        data = os.read(fd, 4096)
        if not data:
            Gtk.main_quit()
            return GLib.SOURCE_REMOVE
        self.input_buffer += data
        while b"\n" in self.input_buffer:
            line, self.input_buffer = self.input_buffer.split(b"\n", 1)
            self.update_view(json.loads(line))
        return GLib.SOURCE_CONTINUE

    def update_view(self, state):
        self.updating = True
        try:
            ready = state["ready"]
            muted = state["muted"] or state["deafened"]
            self.refresh.set_sensitive(ready)
            self.mute.set_sensitive(ready)
            self.mute.set_label("ミュート解除" if muted else "ミュート")
            if not ready:
                self.status.set_text("音声の準備中")
            elif state["connected"]:
                self.status.set_text("ボイスサーバーに接続済み")
            else:
                self.status.set_text("ボイスサーバー未接続")
            if self.pending_volume is None:
                self.volume.set_value(state["masterVolume"])
            self.position.set_active_id(state["overlayPosition"])
            self.compact.set_active(state["compactOverlay"])
        finally:
            self.updating = False

    def run(self):
        self.window.realize()
        xid = self.window.get_window().get_xid()
        # Register this second window under the same Steam launch as Among Us.
        subprocess.run(
            ["xprop", "-id", str(xid), "-f", "STEAM_GAME", "32c", "-set", "STEAM_GAME", "945360"],
            check=True,
        )
        print(f"window {xid}", flush=True)
        GLib.io_add_watch(
            sys.stdin.fileno(), GLib.PRIORITY_DEFAULT, GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR, self.read_state
        )
        self.window.show_all()
        Gtk.main()


if __name__ == "__main__":
    Controls().run()

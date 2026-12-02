/*
 * Host-side preview of every OLED screen state, using the firmware's renderer.
 * Usage: preview <out-dir>  -> <out-dir>/NN.pgm per state; prints "NN|half|label" lines.
 * Run via scripts/oled_preview.py (or the web app's OLED art tab).
 */
#include <stdio.h>
#include "oled_render.h"

#define C CORNE_CONN_VALID
static const struct {
    const char *half, *label, *uses; /* uses: art files (space-separated) this state shows */
    struct corne_oled_state s;
} states[] = {
    {"left", "QWERTY (base): the art", "oled_template", {.show_layer = true, .layer_index = 0, .layer_name = "QWERTY", .battery = 100, .battery_known = true}},
    {"left", "Symbol layer", "icons/layer_symbol", {.show_layer = true, .layer_index = 1, .layer_name = "Symbol", .battery = 80, .battery_known = true}},
    {"left", "Number layer", "icons/layer_number", {.show_layer = true, .layer_index = 2, .layer_name = "Number", .battery = 60, .battery_known = true}},
    {"left", "Function layer, charging", "icons/layer_function icons/bolt", {.show_layer = true, .layer_index = 3, .layer_name = "Function", .battery = 45, .battery_known = true, .charging = true}},
    {"left", "Nav layer", "icons/layer_nav", {.show_layer = true, .layer_index = 4, .layer_name = "Nav", .battery = 30, .battery_known = true}},
    {"left", "Media layer", "icons/layer_media", {.show_layer = true, .layer_index = 5, .layer_name = "Media", .battery = 15, .battery_known = true}},
    {"left", "Mouse layer, battery 5%", "icons/layer_mouse", {.show_layer = true, .layer_index = 6, .layer_name = "Mouse", .battery = 5, .battery_known = true}},
    {"left", "Layer without an icon (its number)", "icons/digits", {.show_layer = true, .layer_index = 7, .layer_name = "Gaming", .battery = 70, .battery_known = true}},
    {"right", "Connected: the art", "oled_template", {.conn = C | CORNE_CONN_BLE | (0 << 4) | CORNE_CONN_CONNECTED, .battery = 90, .battery_known = true}},
    {"right", "BT next/prev → device 2 (3 s)", "icons/conn_bt icons/digits", {.conn = C | CORNE_CONN_BLE | (1 << 4) | CORNE_CONN_CONNECTED, .conn_switched = CORNE_SWITCH_PROFILE, .battery = 90, .battery_known = true}},
    {"right", "Pairing device 3 (flashes)", "icons/conn_bt icons/digits", {.conn = C | CORNE_CONN_BLE | (2 << 4) | CORNE_CONN_OPEN, .blink_on = true, .battery = 70, .battery_known = true}},
    {"right", "Pairing device 3 (flash off)", "oled_template", {.conn = C | CORNE_CONN_BLE | (2 << 4) | CORNE_CONN_OPEN, .blink_on = false, .battery = 70, .battery_known = true}},
    {"right", "Paired computer not connected", "icons/conn_bt icons/conn_cross", {.conn = C | CORNE_CONN_BLE | (1 << 4), .battery = 50, .battery_known = true}},
    {"right", "BT next while on USB → device 4 (3 s)", "icons/conn_bt icons/digits", {.conn = C | CORNE_CONN_USB | CORNE_CONN_USB_READY | (3 << 4) | CORNE_CONN_OPEN, .conn_switched = CORNE_SWITCH_PROFILE, .battery = 90, .battery_known = true, .charging = true}},
    {"right", "Switched to USB (3 s), charging", "icons/conn_usb icons/bolt", {.conn = C | CORNE_CONN_USB | CORNE_CONN_USB_READY, .conn_switched = CORNE_SWITCH_OUTPUT, .battery = 90, .battery_known = true, .charging = true}},
    {"right", "USB selected, no computer", "icons/conn_usb", {.conn = C | CORNE_CONN_USB, .battery = 90, .battery_known = true, .charging = true}},
    {"right", "No news from the left half", "icons/question", {.conn = 0, .battery = 0, .battery_known = false}},
};
#define NS ((int)(sizeof(states) / sizeof(states[0])))

int main(int argc, char **argv) {
    if (argc < 2) return 2;
    for (int i = 0; i < NS; i++) {
        corne_oled_frame f;
        corne_oled_render(&states[i].s, f);
        char path[512];
        snprintf(path, sizeof(path), "%s/%02d.pgm", argv[1], i);
        FILE *o = fopen(path, "wb");
        if (!o) return 1;
        fprintf(o, "P5\n%d %d\n255\n", CORNE_OLED_W, CORNE_OLED_H);
        for (int y = 0; y < CORNE_OLED_H; y++)
            for (int x = 0; x < CORNE_OLED_W; x++) fputc(f[y][x / 8] & (0x80 >> (x & 7)) ? 255 : 0, o);
        fclose(o);
        printf("%02d|%s|%s|%s\n", i, states[i].half, states[i].uses, states[i].label);
    }
    /* sanity: rotating onto the panel keeps every lit pixel */
    corne_oled_frame f; uint8_t panel[32][16]; int lit = 0, back = 0;
    corne_oled_render(&states[4].s, f);
    for (int y = 0; y < 128; y++) for (int x = 0; x < 32; x++) lit += !!(f[y][x / 8] & (0x80 >> (x & 7)));
    for (int r = 0; r < 2; r++) {
        corne_oled_to_panel((const uint8_t(*)[4])f, r ? 90 : 270, false, panel);
        for (int y = 0; y < 32; y++) for (int x = 0; x < 128; x++) back += !!(panel[y][x / 8] & (0x80 >> (x & 7)));
    }
    return back == 2 * lit ? 0 : 3;
}

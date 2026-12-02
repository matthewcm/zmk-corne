/* Host-side preview of the OLED screen states (built and run by scripts/oled_preview.py). */
#include <stdio.h>
#include <string.h>
#include "oled_render.h"

#define SCALE 4
#define GAP 6
static const struct corne_oled_state states[] = {
    /* left half: layers */
    {.show_layer = true, .layer_index = 0, .layer_name = "QWERTY", .battery = 100, .battery_known = true},
    {.show_layer = true, .layer_index = 1, .layer_name = "Symbol", .battery = 80, .battery_known = true},
    {.show_layer = true, .layer_index = 2, .layer_name = "Number", .battery = 60, .battery_known = true},
    {.show_layer = true, .layer_index = 3, .layer_name = "Function", .battery = 45, .battery_known = true, .charging = true},
    {.show_layer = true, .layer_index = 4, .layer_name = "Nav", .battery = 30, .battery_known = true},
    {.show_layer = true, .layer_index = 5, .layer_name = "Media", .battery = 15, .battery_known = true},
    {.show_layer = true, .layer_index = 6, .layer_name = "Mouse", .battery = 5, .battery_known = true},
    /* right half: connection */
    {.conn = CORNE_CONN_VALID | CORNE_CONN_BLE | (0 << 4) | CORNE_CONN_CONNECTED, .battery = 90, .battery_known = true},
    {.conn = CORNE_CONN_VALID | CORNE_CONN_BLE | (1 << 4) | CORNE_CONN_CONNECTED, .conn_switched = CORNE_SWITCH_PROFILE, .battery = 90, .battery_known = true},
    {.conn = CORNE_CONN_VALID | CORNE_CONN_BLE | (2 << 4) | CORNE_CONN_OPEN, .blink_on = true, .battery = 70, .battery_known = true},
    {.conn = CORNE_CONN_VALID | CORNE_CONN_BLE | (2 << 4) | CORNE_CONN_OPEN, .blink_on = false, .battery = 70, .battery_known = true},
    {.conn = CORNE_CONN_VALID | CORNE_CONN_BLE | (1 << 4), .battery = 50, .battery_known = true},
    {.conn = CORNE_CONN_VALID | CORNE_CONN_USB | CORNE_CONN_USB_READY | (3 << 4) | CORNE_CONN_OPEN, .conn_switched = CORNE_SWITCH_PROFILE, .battery = 90, .battery_known = true, .charging = true},
    {.conn = CORNE_CONN_VALID | CORNE_CONN_USB | CORNE_CONN_USB_READY, .conn_switched = CORNE_SWITCH_OUTPUT, .battery = 90, .battery_known = true, .charging = true},
    {.conn = 0, .battery = 0, .battery_known = false},
};
#define NS ((int)(sizeof(states) / sizeof(states[0])))

int main(int argc, char **argv) {
    if (argc < 2) return 2;
    int w = NS * (CORNE_OLED_W * SCALE + GAP) + GAP, h = CORNE_OLED_H * SCALE + 2 * GAP;
    static unsigned char img[2 * GAP + CORNE_OLED_H * SCALE][NS * (CORNE_OLED_W * SCALE + GAP) + GAP];
    memset(img, 60, sizeof(img));
    for (int i = 0; i < NS; i++) {
        corne_oled_frame f;
        corne_oled_render(&states[i], f);
        for (int y = 0; y < CORNE_OLED_H * SCALE; y++)
            for (int x = 0; x < CORNE_OLED_W * SCALE; x++) {
                int on = f[y / SCALE][x / SCALE / 8] & (0x80 >> ((x / SCALE) & 7));
                img[GAP + y][GAP + i * (CORNE_OLED_W * SCALE + GAP) + x] = on ? 235 : 8;
            }
    }
    FILE *o = fopen(argv[1], "wb");
    fprintf(o, "P5\n%d %d\n255\n", w, h);
    fwrite(img, 1, sizeof(img), o);
    fclose(o);
    /* sanity: the panel rotation round-trips every lit pixel */
    corne_oled_frame f; uint8_t panel[32][16]; int lit = 0, back = 0;
    corne_oled_render(&states[4], f);
    for (int r = 0; r < 2; r++) {
        corne_oled_to_panel((const uint8_t(*)[4])f, r ? 90 : 270, false, panel);
        for (int y = 0; y < 32; y++) for (int x = 0; x < 128; x++) back += !!(panel[y][x / 8] & (0x80 >> (x & 7)));
    }
    for (int y = 0; y < 128; y++) for (int x = 0; x < 32; x++) lit += !!(f[y][x / 8] & (0x80 >> (x & 7)));
    printf("states %d, lit %d, panel lit (270+90) %d\n", NS, lit, back / 2);
    return back == 2 * lit ? 0 : 1;
}

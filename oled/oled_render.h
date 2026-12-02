/*
 * Corne OLED screen: the art template (art/oled_template.png) plus live status.
 * Pure C (no Zephyr), so scripts/oled_preview.py can run the same code on the host.
 *
 * Portrait layout, 32x128 (the 128x32 panel turned on its side):
 *   top circle   left half: layer icon (the art's own icon on the base layer)
 *                right half: the art's icon while connected; Bluetooth logo + device number for a
 *                few seconds after switching device; logo + number flashing while pairing;
 *                logo with an X when no paired computer is connected; ? = no news from the left
 *   above "mcm"  battery level, with a bolt while charging (both halves), in place of the dotted line
 *   the rest     the art, untouched
 */
#pragma once

#include <stdbool.h>
#include <stdint.h>

#define CORNE_OLED_W 32
#define CORNE_OLED_H 128

/* Connection state, packed into one word so the left half can relay it to the right.
 * The BLE fields always describe the selected Bluetooth profile, even while typing over USB. */
#define CORNE_CONN_VALID (1u << 15)    /* 0 = unknown (e.g. right half not connected to the left) */
#define CORNE_CONN_USB 1u              /* output in use: USB ... */
#define CORNE_CONN_BLE 2u              /* ... or Bluetooth */
#define CORNE_CONN_TRANSPORT(c) ((c) & 0x3u)
#define CORNE_CONN_PROFILE(c) (((c) >> 4) & 0xfu) /* selected Bluetooth profile, 0-based */
#define CORNE_CONN_CONNECTED (1u << 8) /* that profile's computer is connected */
#define CORNE_CONN_OPEN (1u << 9)      /* that profile isn't paired yet (pairing mode) */
#define CORNE_CONN_USB_READY (1u << 10) /* USB host connected */

enum corne_conn_switch { CORNE_SWITCH_NONE, CORNE_SWITCH_PROFILE, CORNE_SWITCH_OUTPUT };

struct corne_oled_state {
    bool show_layer;       /* true on the left half: top circle shows the layer, else the connection */
    uint8_t layer_index;
    const char *layer_name; /* display-name from the keymap; picks the icon */
    uint8_t battery;        /* 0-100 */
    bool battery_known;
    bool charging;
    uint32_t conn;
    uint8_t conn_switched;  /* right half: enum corne_conn_switch, for a few seconds after a switch */
    bool blink_on;          /* right half: blink phase while pairing */
};

/* Portrait frame: 128 rows of 4 bytes, MSB = leftmost pixel, 1 = lit. */
typedef uint8_t corne_oled_frame[CORNE_OLED_H][CORNE_OLED_W / 8];

void corne_oled_render(const struct corne_oled_state *s, corne_oled_frame out);

/*
 * Rotate the portrait frame onto the 128x32 panel (row-major, 16 bytes/row, MSB first).
 * rotation 270: portrait top = panel left; 90: portrait top = panel right.
 */
void corne_oled_to_panel(const corne_oled_frame in, int rotation, bool invert, uint8_t out[32][16]);

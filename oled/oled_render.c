/* Corne OLED screen renderer - see oled_render.h. Pure C, also built on the host for previews. */
#include <string.h>

#include "oled_render.h"
#include "oled_template.h"

/* Top circle of the art: centre and the clear square inside it. */
#define CX 16
#define CY 16
#define BOX_LO 9
#define BOX_HI 23
/* Gap between the first and second circle, where the battery goes. */
#define GAP_TOP 30
#define GAP_BOTTOM 37

static void set_px(corne_oled_frame f, int x, int y, int v) {
    if (x < 0 || y < 0 || x >= CORNE_OLED_W || y >= CORNE_OLED_H) {
        return;
    }
    if (v) {
        f[y][x >> 3] |= 0x80 >> (x & 7);
    } else {
        f[y][x >> 3] &= ~(0x80 >> (x & 7));
    }
}

/* Draw an ASCII-art glyph ('#' = lit) with its top-left at (x, y). Dotted = every other pixel. */
static void glyph(corne_oled_frame f, const char *const *rows, int n, int x, int y, bool dotted) {
    for (int r = 0; r < n; r++) {
        for (int c = 0; rows[r][c]; c++) {
            if (rows[r][c] == '#' && (!dotted || ((x + c + y + r) & 1) == 0)) {
                set_px(f, x + c, y + r, 1);
            }
        }
    }
}

static int glyph_w(const char *const *rows) { return (int)strlen(rows[0]); }

#define N(a) ((int)(sizeof(a) / sizeof((a)[0])))
/* Draw centred in the top circle. */
#define CENTRED(f, g, dotted) glyph(f, g, N(g), CX - glyph_w(g) / 2, CY - N(g) / 2, dotted)

/* ------------------------------------------------------------------ glyphs */
static const char *const digits[10][7] = {
    {".###.", "#...#", "#..##", "#.#.#", "##..#", "#...#", ".###."},
    {"..#..", ".##..", "..#..", "..#..", "..#..", "..#..", ".###."},
    {".###.", "#...#", "....#", "...#.", "..#..", ".#...", "#####"},
    {"#####", "...#.", "..#..", "...#.", "....#", "#...#", ".###."},
    {"...#.", "..##.", ".#.#.", "#..#.", "#####", "...#.", "...#."},
    {"#####", "#....", "####.", "....#", "....#", "#...#", ".###."},
    {"..##.", ".#...", "#....", "####.", "#...#", "#...#", ".###."},
    {"#####", "....#", "...#.", "..#..", ".#...", ".#...", ".#..."},
    {".###.", "#...#", "#...#", ".###.", "#...#", "#...#", ".###."},
    {".###.", "#...#", "#...#", ".####", "....#", "...#.", ".##.."},
};
static const char *const question[] = {".###.", "#...#", "....#", "...#.", "..#..", ".....", "..#.."};

/* Layer icons */
static const char *const icon_symbol[] = {
    ".##...##.", ".#.....#.", ".#.....#.", ".#.....#.", "#...#...#",
    ".#.....#.", ".#.....#.", ".#.....#.", ".##...##.",
};
static const char *const icon_number[] = {
    ".#..##..##.", "##....#...#", ".#...#...#.", ".#..#.....#", "###.###.##.",
};
static const char *const icon_function[] = {
    "#####......", "#..........", "#.....####.", "####..#...#",
    "#.....#...#", "#.....#...#", "#.....#...#",
};
static const char *const icon_nav[] = {
    "......#......", ".....###.....", "....#####....", ".............",
    "..#.......#..", ".##.......##.", "###...#...###", ".##.......##.",
    "..#.......#..", ".............", "....#####....", ".....###.....",
    "......#......",
};
static const char *const icon_media[] = {
    "...#######", "...#######", "...#.....#", "...#.....#", "...#.....#",
    "...#.....#", ".###...###", "####..####", "####..####", ".##....##.",
};
static const char *const icon_mouse[] = {
    "..#####..", ".#..#..#.", "#...#...#", "#...#...#", "#########", "#.......#",
    "#.......#", "#.......#", "#.......#", ".#.....#.", "..#####..",
};

/* Connection icons */
static const char *const icon_usb[] = {
    ".....#.....", "....###....", "...#####...", ".....#.....", ".##..#..###",
    ".##..#..###", "..#..#...#.", "...#.#..#..", "....###....", ".....#.....",
    ".....#.....", "....###....", "....###....",
};
static const char *const icon_bt[] = {
    "..#..", "..##.", "#.#.#", ".###.", "..#..", ".###.", "#.#.#", "..##.", "..#..",
};

static const char *const cross[] = {"#...#", ".#.#.", "..#..", ".#.#.", "#...#", ".....", "....."};
static const char *const bolt[] = {"..#", ".#.", "###", ".#.", "#.."};

/* ------------------------------------------------------------------ pieces */
static void clear_rect(corne_oled_frame f, int x0, int y0, int x1, int y1) {
    for (int y = y0; y <= y1; y++) {
        for (int x = x0; x <= x1; x++) {
            set_px(f, x, y, 0);
        }
    }
}

static char lower(char c) { return (c >= 'A' && c <= 'Z') ? (char)(c - 'A' + 'a') : c; }

static bool name_is(const char *name, const char *prefix) {
    if (!name) {
        return false;
    }
    for (; *prefix; prefix++, name++) {
        if (lower(*name) != *prefix) {
            return false;
        }
    }
    return true;
}

static void draw_layer(corne_oled_frame f, const struct corne_oled_state *s) {
    const char *n = s->layer_name;
    if (s->layer_index == 0 || name_is(n, "qwe") || name_is(n, "bas") || name_is(n, "def")) {
        return; /* base layer: keep the art's own icon */
    }
    clear_rect(f, BOX_LO, BOX_LO, BOX_HI, BOX_HI);
    if (name_is(n, "sym")) {
        CENTRED(f, icon_symbol, false);
    } else if (name_is(n, "num")) {
        CENTRED(f, icon_number, false);
    } else if (name_is(n, "fn") || name_is(n, "fun")) {
        CENTRED(f, icon_function, false);
    } else if (name_is(n, "nav")) {
        CENTRED(f, icon_nav, false);
    } else if (name_is(n, "med")) {
        CENTRED(f, icon_media, false);
    } else if (name_is(n, "mou")) {
        CENTRED(f, icon_mouse, false);
    } else {
        CENTRED(f, digits[s->layer_index % 10], false); /* unknown layer: its number */
    }
}

static void draw_bt_number(corne_oled_frame f, uint32_t c) {
    /* Bluetooth rune + device number (1-based), side by side: 5 + 2 + 5 = 12 wide */
    int x = CX - 6, y = CY - 4;
    glyph(f, icon_bt, N(icon_bt), x, y, false);
    glyph(f, digits[(CORNE_CONN_PROFILE(c) + 1) % 10], 7, x + 7, y + 2, false);
}

static void draw_connection(corne_oled_frame f, const struct corne_oled_state *s) {
    uint32_t c = s->conn;
    if (!(c & CORNE_CONN_VALID)) {
        clear_rect(f, BOX_LO, BOX_LO, BOX_HI, BOX_HI);
        CENTRED(f, question, false);
        return;
    }
    bool usb = CORNE_CONN_TRANSPORT(c) == CORNE_CONN_USB;
    bool ble_connected = c & CORNE_CONN_CONNECTED;

    /* Just switched: show what we switched to, for a few seconds */
    if (s->conn_switched == CORNE_SWITCH_PROFILE || (s->conn_switched == CORNE_SWITCH_OUTPUT && !usb)) {
        clear_rect(f, BOX_LO, BOX_LO, BOX_HI, BOX_HI);
        draw_bt_number(f, c);
        return;
    }
    if (s->conn_switched == CORNE_SWITCH_OUTPUT) {
        clear_rect(f, BOX_LO, BOX_LO, BOX_HI, BOX_HI);
        CENTRED(f, icon_usb, false);
        return;
    }

    if (usb) {
        if (c & CORNE_CONN_USB_READY) {
            return; /* typing over USB: keep the art */
        }
        clear_rect(f, BOX_LO, BOX_LO, BOX_HI, BOX_HI);
        CENTRED(f, icon_usb, true); /* USB selected but no computer: dotted */
        return;
    }
    if (ble_connected) {
        return; /* typing over Bluetooth: keep the art */
    }
    clear_rect(f, BOX_LO, BOX_LO, BOX_HI, BOX_HI);
    if (c & CORNE_CONN_OPEN) {
        if (s->blink_on) {
            draw_bt_number(f, c); /* pairing mode: flashing */
        }
    } else {
        /* paired, but that computer isn't connected: logo with an X */
        int x = CX - 6, y = CY - 4;
        glyph(f, icon_bt, N(icon_bt), x, y, false);
        glyph(f, cross, N(cross), x + 7, y + 2, false);
    }
}

static void draw_battery(corne_oled_frame f, const struct corne_oled_state *s) {
    clear_rect(f, 0, GAP_TOP, CORNE_OLED_W - 1, GAP_BOTTOM);
    const int x0 = 5, x1 = 25, y0 = GAP_TOP + 1, y1 = GAP_TOP + 6;
    for (int x = x0; x <= x1; x++) {
        set_px(f, x, y0, 1);
        set_px(f, x, y1, 1);
    }
    for (int y = y0; y <= y1; y++) {
        set_px(f, x0, y, 1);
        set_px(f, x1, y, 1);
    }
    for (int y = y0 + 2; y <= y1 - 2; y++) { /* terminal nub */
        set_px(f, x1 + 1, y, 1);
        set_px(f, x1 + 2, y, 1);
    }
    if (s->battery_known) {
        const int span = x1 - x0 - 3; /* 17 px of fill inside a 1 px margin */
        int fill = (s->battery * span + 50) / 100;
        if (s->battery > 0 && fill == 0) {
            fill = 1;
        }
        for (int y = y0 + 2; y <= y1 - 2; y++) {
            for (int x = 0; x < fill; x++) {
                set_px(f, x0 + 2 + x, y, 1);
            }
        }
    }
    if (s->charging) {
        glyph(f, bolt, N(bolt), x1 + 3, y0, false);
    }
}

void corne_oled_render(const struct corne_oled_state *s, corne_oled_frame out) {
    memcpy(out, corne_oled_template, sizeof(corne_oled_frame));
    if (s->show_layer) {
        draw_layer(out, s);
    } else {
        draw_connection(out, s);
    }
    draw_battery(out, s);
}

void corne_oled_to_panel(const corne_oled_frame in, int rotation, bool invert, uint8_t out[32][16]) {
    memset(out, invert ? 0xff : 0x00, 32 * 16);
    for (int py = 0; py < CORNE_OLED_H; py++) {
        for (int px = 0; px < CORNE_OLED_W; px++) {
            if (!(in[py][px >> 3] & (0x80 >> (px & 7)))) {
                continue;
            }
            int x = rotation == 90 ? 127 - py : py;
            int y = rotation == 90 ? px : 31 - px;
            if (invert) {
                out[y][x >> 3] &= ~(0x80 >> (x & 7));
            } else {
                out[y][x >> 3] |= 0x80 >> (x & 7);
            }
        }
    }
}

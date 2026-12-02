/*
 * Custom ZMK status screen: the art from art/oled_template.png with live status (see oled_render.h).
 * Left half: layer icon + battery. Right half: connection (relayed from the left) + battery.
 */
#include <zephyr/kernel.h>
#include <lvgl.h>

#include <zmk/battery.h>
#include <zmk/display.h>
#include <zmk/event_manager.h>
#include <zmk/events/battery_state_changed.h>
#include <zmk/usb.h>
#include <zmk/events/usb_conn_state_changed.h>

#define IS_CENTRAL (!IS_ENABLED(CONFIG_ZMK_SPLIT) || IS_ENABLED(CONFIG_ZMK_SPLIT_ROLE_CENTRAL))

#if IS_CENTRAL
#include <zmk/keymap.h>
#include <zmk/events/layer_state_changed.h>
#include <zmk/events/endpoint_changed.h>
#include <zmk/events/ble_active_profile_changed.h>
#else
#include <zmk/events/split_peripheral_status_changed.h>
#endif

#include <zephyr/logging/log.h>
LOG_MODULE_REGISTER(corne_oled, CONFIG_ZMK_LOG_LEVEL);

#include "corne_oled.h"
#include "oled_render.h"

static K_MUTEX_DEFINE(state_lock);
static struct corne_oled_state state = {.show_layer = IS_CENTRAL};

/* LVGL 1-bit indexed image covering the panel: 2 palette entries + 32 rows of 16 bytes. */
static uint8_t img_buf[8 + 32 * 16];
static lv_img_dsc_t img_dsc = {
    .header.cf = LV_IMG_CF_INDEXED_1BIT,
    .header.always_zero = 0,
    .header.w = 128,
    .header.h = 32,
    .data_size = sizeof(img_buf),
    .data = img_buf,
};
static lv_obj_t *img;

static void redraw(void) {
    static corne_oled_frame frame;
    struct corne_oled_state s;
    k_mutex_lock(&state_lock, K_FOREVER);
    s = state;
    k_mutex_unlock(&state_lock);
    corne_oled_render(&s, frame);
    corne_oled_to_panel((const uint8_t(*)[4])frame, CONFIG_CORNE_OLED_ROTATION,
                        IS_ENABLED(CONFIG_CORNE_OLED_INVERT), (uint8_t(*)[16])(img_buf + 8));
    if (img) {
        lv_obj_invalidate(img);
    }
}

static void redraw_cb(struct k_work *work) { redraw(); }
static K_WORK_DEFINE(redraw_work, redraw_cb);

static void request_redraw(void) {
    if (zmk_display_is_initialized()) {
        k_work_submit_to_queue(zmk_display_work_q(), &redraw_work);
    }
}

static void refresh_state(void) {
    k_mutex_lock(&state_lock, K_FOREVER);
    state.battery = zmk_battery_state_of_charge();
    state.battery_known = true;
#if IS_ENABLED(CONFIG_USB_DEVICE_STACK)
    state.charging = zmk_usb_is_powered();
#endif
#if IS_CENTRAL
    state.layer_index = zmk_keymap_highest_layer_active();
    state.layer_name = zmk_keymap_layer_name(zmk_keymap_layer_index_to_id(state.layer_index));
#endif
    k_mutex_unlock(&state_lock);
}

/* ---------------------------------------------------------------- right half: relayed state */
#if !IS_CENTRAL
#define SWITCH_SHOW_MS 3000
#define BLINK_MS 500

static uint32_t last_valid_conn; /* to spot a device switch */

static bool pairing(uint32_t c) {
    return (c & CORNE_CONN_VALID) && CORNE_CONN_TRANSPORT(c) == CORNE_CONN_BLE &&
           (c & CORNE_CONN_OPEN) && !(c & CORNE_CONN_CONNECTED);
}

static void stale_cb(struct k_work *work) {
    LOG_WRN("no connection state from the left half for %d ms", 3 * CONFIG_CORNE_OLED_RELAY_INTERVAL_MS);
    k_mutex_lock(&state_lock, K_FOREVER);
    state.conn = 0; /* no news from the left half: show "?" */
    k_mutex_unlock(&state_lock);
    request_redraw();
}
static K_WORK_DELAYABLE_DEFINE(stale_work, stale_cb);

static void switch_end_cb(struct k_work *work) {
    k_mutex_lock(&state_lock, K_FOREVER);
    state.conn_switched = CORNE_SWITCH_NONE;
    k_mutex_unlock(&state_lock);
    request_redraw();
}
static K_WORK_DELAYABLE_DEFINE(switch_end_work, switch_end_cb);

static void blink_cb(struct k_work *work);
static K_WORK_DELAYABLE_DEFINE(blink_work, blink_cb);
static void blink_cb(struct k_work *work) {
    k_mutex_lock(&state_lock, K_FOREVER);
    bool on = pairing(state.conn);
    state.blink_on = on ? !state.blink_on : false;
    k_mutex_unlock(&state_lock);
    request_redraw();
    if (on) {
        k_work_schedule(&blink_work, K_MSEC(BLINK_MS));
    }
}

void corne_oled_set_remote_conn(uint32_t packed) {
    LOG_DBG("connection state from the left half: 0x%04x", packed);
    k_mutex_lock(&state_lock, K_FOREVER);
    bool changed = state.conn != packed;
    /* a different profile or output than last time: show which for a few seconds */
    uint8_t switched = CORNE_SWITCH_NONE;
    if ((packed & CORNE_CONN_VALID) && (last_valid_conn & CORNE_CONN_VALID)) {
        if (CORNE_CONN_PROFILE(packed) != CORNE_CONN_PROFILE(last_valid_conn)) {
            switched = CORNE_SWITCH_PROFILE;
        } else if (CORNE_CONN_TRANSPORT(packed) != CORNE_CONN_TRANSPORT(last_valid_conn)) {
            switched = CORNE_SWITCH_OUTPUT;
        }
    } else if (packed & CORNE_CONN_VALID) {
        switched = CORNE_SWITCH_OUTPUT; /* first news after start-up / reconnect: show where we type */
    }
    if (packed & CORNE_CONN_VALID) {
        last_valid_conn = packed;
    }
    if (switched) {
        state.conn_switched = switched;
    }
    state.conn = packed;
    k_mutex_unlock(&state_lock);

    k_work_reschedule(&stale_work, K_MSEC(3 * CONFIG_CORNE_OLED_RELAY_INTERVAL_MS));
    if (switched) {
        k_work_reschedule(&switch_end_work, K_MSEC(SWITCH_SHOW_MS));
    }
    if (pairing(packed) && !k_work_delayable_is_pending(&blink_work)) {
        k_work_schedule(&blink_work, K_NO_WAIT);
    }
    if (changed || switched) {
        request_redraw();
    }
}
#endif

/* ---------------------------------------------------------------- events */
static int status_listener(const zmk_event_t *eh) {
#if !IS_CENTRAL
    const struct zmk_split_peripheral_status_changed *split = as_zmk_split_peripheral_status_changed(eh);
    if (split && !split->connected) {
        k_mutex_lock(&state_lock, K_FOREVER);
        state.conn = 0;
        k_mutex_unlock(&state_lock);
    }
#endif
    refresh_state();
    request_redraw();
    return ZMK_EV_EVENT_BUBBLE;
}

ZMK_LISTENER(corne_oled_status, status_listener);
ZMK_SUBSCRIPTION(corne_oled_status, zmk_battery_state_changed);
#if IS_ENABLED(CONFIG_USB_DEVICE_STACK)
ZMK_SUBSCRIPTION(corne_oled_status, zmk_usb_conn_state_changed);
#endif
#if IS_CENTRAL
ZMK_SUBSCRIPTION(corne_oled_status, zmk_layer_state_changed);
#else
ZMK_SUBSCRIPTION(corne_oled_status, zmk_split_peripheral_status_changed);
#endif

/* ---------------------------------------------------------------- screen */
lv_obj_t *zmk_display_status_screen(void) {
    /* Palette: index 0 = dark, 1 = lit. The panel is inverted in hardware (inversion-on), so
     * LVGL white is a dark pixel and black is lit - the same convention as ZMK's built-in screen. */
    lv_color32_t *pal = (lv_color32_t *)img_buf;
    pal[0].full = 0xffffffff;
    pal[1].full = 0xff000000;

    lv_obj_t *screen = lv_obj_create(NULL);
    img = lv_img_create(screen);
    lv_obj_set_pos(img, 0, 0);

    refresh_state();
    redraw();
    lv_img_set_src(img, &img_dsc);
    return screen;
}

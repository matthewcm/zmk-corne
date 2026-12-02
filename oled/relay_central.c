/*
 * Left half: send the active endpoint (USB / BLE profile + connected) to the right half, whose OLED
 * shows it. Uses ZMK's split "run behavior" channel to invoke the right half's `oledst` behavior.
 */
#include <zephyr/kernel.h>
#include <zephyr/init.h>

#include <zmk/behavior.h>
#include <zmk/ble.h>
#include <zmk/endpoints.h>
#include <zmk/event_manager.h>
#include <zmk/events/ble_active_profile_changed.h>
#include <zmk/events/endpoint_changed.h>
#include <zmk/split/bluetooth/central.h>
#include <zmk/usb.h>

#include <zephyr/logging/log.h>
LOG_MODULE_REGISTER(corne_oled_relay, CONFIG_ZMK_LOG_LEVEL);

#include "corne_oled.h"
#include "oled_render.h"

uint32_t corne_oled_local_conn(void) {
    struct zmk_endpoint_instance ep = zmk_endpoints_selected();
    uint32_t c = CORNE_CONN_VALID;
    if (ep.transport == ZMK_TRANSPORT_USB) {
        c |= CORNE_CONN_USB;
        if (zmk_usb_is_hid_ready()) {
            c |= CORNE_CONN_CONNECTED;
        }
    } else {
        c |= CORNE_CONN_BLE | ((uint32_t)(ep.ble.profile_index & 0xf) << 4);
        if (zmk_ble_active_profile_is_connected()) {
            c |= CORNE_CONN_CONNECTED;
        }
        if (zmk_ble_active_profile_is_open()) {
            c |= CORNE_CONN_OPEN;
        }
    }
    return c;
}

static void send_cb(struct k_work *work);
static K_WORK_DELAYABLE_DEFINE(send_work, send_cb);

static void send_cb(struct k_work *work) {
    struct zmk_behavior_binding binding = {
        .behavior_dev = "oledst", .param1 = corne_oled_local_conn(), .param2 = 0};
    struct zmk_behavior_binding_event event = {.position = 0, .timestamp = k_uptime_get()};
    /* Fails harmlessly while the right half is disconnected; the timer retries. */
    int err = zmk_split_bt_invoke_behavior(0, &binding, event, true);
    LOG_DBG("sent connection state 0x%04x to the right half (queue result %d)", binding.param1, err);
    k_work_schedule(&send_work, K_MSEC(CONFIG_CORNE_OLED_RELAY_INTERVAL_MS));
}

static int relay_listener(const zmk_event_t *eh) {
    k_work_reschedule(&send_work, K_MSEC(100));
    return ZMK_EV_EVENT_BUBBLE;
}

ZMK_LISTENER(corne_oled_relay, relay_listener);
ZMK_SUBSCRIPTION(corne_oled_relay, zmk_endpoint_changed);
ZMK_SUBSCRIPTION(corne_oled_relay, zmk_ble_active_profile_changed);

static int relay_init(void) {
    k_work_schedule(&send_work, K_SECONDS(3));
    return 0;
}

SYS_INIT(relay_init, APPLICATION, CONFIG_APPLICATION_INIT_PRIORITY);

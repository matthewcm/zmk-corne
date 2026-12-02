/* Right half: the `oledst` behavior the left half invokes to tell us its connection state. */
#define DT_DRV_COMPAT zmk_behavior_oled_status

#include <zephyr/device.h>
#include <drivers/behavior.h>
#include <zmk/behavior.h>

#include <zephyr/logging/log.h>
LOG_MODULE_REGISTER(corne_oled_rx, CONFIG_ZMK_LOG_LEVEL);

#include "corne_oled.h"

#if DT_HAS_COMPAT_STATUS_OKAY(DT_DRV_COMPAT)

static int oledst_pressed(struct zmk_behavior_binding *binding,
                          struct zmk_behavior_binding_event event) {
    LOG_DBG("oledst invoked: 0x%04x", binding->param1);
    corne_oled_set_remote_conn(binding->param1);
    return ZMK_BEHAVIOR_OPAQUE;
}

static int oledst_released(struct zmk_behavior_binding *binding,
                           struct zmk_behavior_binding_event event) {
    return ZMK_BEHAVIOR_OPAQUE;
}

static int oledst_init(const struct device *dev) { return 0; }

static const struct behavior_driver_api oledst_api = {
    .binding_pressed = oledst_pressed,
    .binding_released = oledst_released,
};

BEHAVIOR_DT_INST_DEFINE(0, oledst_init, NULL, NULL, NULL, POST_KERNEL,
                        CONFIG_KERNEL_INIT_PRIORITY_DEFAULT, &oledst_api);

#endif

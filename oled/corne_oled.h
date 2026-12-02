#pragma once
#include <stdint.h>

/* Left half: current connection state, packed (see oled_render.h). */
uint32_t corne_oled_local_conn(void);
/* Right half: connection state relayed from the left half. */
void corne_oled_set_remote_conn(uint32_t packed);

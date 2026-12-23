package com.noaul.nono.session

import org.junit.Assert.*
import org.junit.Test

class SafeRouteTest {
    private val routes = SafeRoute("https://noaul.com")
    @Test fun restoresOnlyAppGetRoutesAndDropsQueryAndFragment() {
        assertEquals("https://noaul.com/dashboard/links", routes.restore("https://noaul.com/dashboard/links?private=secret#form"))
        assertEquals("https://noaul.com/nodesk/", routes.restore("https://noaul.com/nodesk/"))
        assertEquals("https://noaul.com/admin", routes.restore("https://noaul.com/admin"))
        assertEquals("https://noaul.com/", routes.restore("https://noaul.com/"))
        listOf(
            "/blog", "/api/export", "/dashboard/api/links", "/dashboard/%61pi/logout",
            "/nomoney/domains", "/nostar/", "/yumi/domains", "/login", "/mobile/capture",
            "/unknown/mutation", "/dashboard/../api/logout", "//evil.example/nodesk"
        ).forEach {
            assertNull(it, routes.restore("https://noaul.com$it"))
        }
        assertNull(routes.restore("https://evil.example/nodesk"))
    }
}

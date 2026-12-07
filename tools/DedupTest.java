package com.creao.golddesk;

/** JVM unit test of the v1.1 alert de-duplication state machine (pure function). */
public class DedupTest {
    public static void main(String[] a) {
        // {pass, active, newDir, expected}
        Object[][] cases = {
            {true,  "",     "LONG",  "new"},       // first position after silence
            {true,  "LONG", "LONG",  null},        // persistent -> silent
            {true,  "LONG", "SHORT", "flip"},      // direction flip
            {true,  "SHORT","LONG",  "flip"},      // flip back
            {false, "LONG", "NONE",  "expired"},   // position closed -> notice
            {false, "",     "NONE",  null},        // silent while nothing active
            {false, "SHORT","NONE",  "expired"},
            {true,  "",     "SHORT", "new"}
        };
        int fail = 0;
        System.out.printf("%-6s %-8s %-8s %-10s %-10s%n", "pass", "active", "dir", "expected", "got");
        for (Object[] c : cases) {
            String got = Notifier.decide((Boolean) c[0], (String) c[1], (String) c[2]);
            boolean ok = (got == null && c[3] == null) || (got != null && got.equals(c[3]));
            if (!ok) fail++;
            System.out.printf("%-6s %-8s %-8s %-10s %-10s %s%n",
                    c[0], "[" + c[1] + "]", c[2],
                    c[3] == null ? "silent" : c[3],
                    got == null ? "silent" : got, ok ? "OK" : "FAIL");
        }
        System.out.println(fail == 0 ? "DEDUP_TEST_OK (" + cases.length + " cases)" : "DEDUP_TEST_FAIL " + fail);
        if (fail > 0) System.exit(1);
    }
}

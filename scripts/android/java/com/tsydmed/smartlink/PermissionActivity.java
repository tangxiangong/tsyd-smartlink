package com.tsydmed.smartlink;

import android.app.Activity;
import android.os.Bundle;

/** Only the Android system permission prompt is shown. */
public final class PermissionActivity extends Activity {
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        String[] permissions = getIntent().getStringArrayExtra("permissions");
        if (permissions == null) finish();
        else if (state == null) requestPermissions(permissions, 1);
    }
    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == 1) {
            NativeBridge.permissionFinished(getIntent().getLongExtra("request", -1));
            finish();
        }
    }
}

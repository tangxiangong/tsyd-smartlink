package com.tsydmed.smartlink;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.net.Uri;
import android.content.Context;

/** Sets the private data directory before NSH starts native device commands. */
public final class SmartLinkProvider extends ContentProvider {
    private static native void initialize(String filesDir);

    @Override public boolean onCreate() {
        Context app = getContext().getApplicationContext();
        System.loadLibrary("nsh");
        initialize(app.getFilesDir().getAbsolutePath());
        return true;
    }

    @Override public Cursor query(Uri uri, String[] projection, String selection, String[] args, String order) {
        throw new UnsupportedOperationException();
    }
    @Override public String getType(Uri uri) { return null; }
    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String selection, String[] args) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String selection, String[] args) { throw new UnsupportedOperationException(); }
}

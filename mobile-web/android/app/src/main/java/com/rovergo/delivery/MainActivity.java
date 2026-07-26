package com.rovergo.delivery;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(RoverVoicePlugin.class);
        super.onCreate(savedInstanceState);
    }
}

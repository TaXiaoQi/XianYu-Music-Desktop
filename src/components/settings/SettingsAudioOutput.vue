<script setup lang="ts">
import SettingsPluginHost from './SettingsPluginHost.vue';
import AudioDiagnosticsPanel from './AudioDiagnosticsPanel.vue';
import AudioProcessingSection from './audioOutput/AudioProcessingSection.vue';
import OnlinePlaybackSection from './audioOutput/OnlinePlaybackSection.vue';
import PlaybackOutputSection from './audioOutput/PlaybackOutputSection.vue';
</script>

<template>
  <div class="w-full space-y-8 animate-in fade-in slide-in-from-bottom-2 duration-300">
    <AudioProcessingSection />
    <OnlinePlaybackSection />
    <PlaybackOutputSection />

    <SettingsPluginHost />

    <AudioDiagnosticsPanel />
  </div>
</template>

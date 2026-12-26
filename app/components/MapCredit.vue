<script setup lang="ts">
// The credit the basemap licences require, in the wording OpenFreeMap asks for.
// It must stay in view without a tap, so it never folds behind a button.
</script>

<template>
  <!-- The links fill the height of their line, so on two lines the tap areas
       touch but do not overlap. -->
  <p class="pointer-events-auto rounded-2xl border border-border/60 bg-card/90 px-3 py-0.5 text-2xs leading-4.5 text-muted-foreground shadow-lg [&_a]:py-0.5">
    <TextLink href="https://openfreemap.org/">OpenFreeMap</TextLink>
    ©&nbsp;<TextLink href="https://www.openmaptiles.org/">OpenMapTiles</TextLink>
    Data from <TextLink href="https://www.openstreetmap.org/copyright">OpenStreetMap</TextLink>
  </p>
</template>

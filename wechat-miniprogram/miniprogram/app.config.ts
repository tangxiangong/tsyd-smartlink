export default defineAppConfig({
  pages: [
    "pages/overview/overview",
  ],
  subPackages: [
    {
      root: "workspace",
      pages: [
        "device/device",
        "logs/logs",
        "infusion-logs/infusion-logs",
        "injection-logs/injection-logs",
      ],
    },
  ],
  window: {
    navigationBarTextStyle: "black",
    navigationStyle: "custom",
    backgroundColor: "#eaf1f2",
  },
  darkmode: true,
  style: "v2",
  renderer: "skyline",
  rendererOptions: {
    skyline: {
      defaultDisplayBlock: true,
      defaultContentBox: true,
      disableABTest: true,
      sdkVersionBegin: "3.0.0",
      sdkVersionEnd: "15.255.255",
    },
  },
  componentFramework: "glass-easel",
  sitemapLocation: "sitemap.json",
  lazyCodeLoading: "requiredComponents",
});

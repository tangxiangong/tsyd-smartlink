import assert from "node:assert/strict";
import test from "node:test";
import {
  lanDiscoveryCandidates,
  matchesSetupIdentity,
  runBoundedProbes,
  ProbeCapacityError,
  trustedDeviceId,
} from "../miniprogram/services/lan-discovery";
import {
  lanDeviceId,
  trustedSavedEndpointMatchesLanProbe,
  trustedRecordForLanDevice,
  trustedWifiDeviceMatchesLanProbe,
} from "../miniprogram/services/lan-reconnect";
import type { LanDevice } from "../miniprogram/services/lan-discovery";
import type { TrustedWifiDevice } from "../miniprogram/services/trusted-wifi-store";

test("candidates cover the entire subnet", () => {
  const hosts = lanDiscoveryCandidates("192.168.1.8", "255.255.255.0");
  assert.equal(hosts.length, 253);
  assert.ok(hosts.includes("192.168.1.7"));
  assert.ok(hosts.includes("192.168.1.150"));
  assert.ok(hosts.includes("192.168.1.254"));
  assert.ok(!hosts.includes("192.168.1.8"));
  assert.ok(!hosts.includes("192.168.1.0"));
  assert.ok(!hosts.includes("192.168.1.255"));
});

test("wide subnets are narrowed to the phone's own /24", () => {
  const hosts = lanDiscoveryCandidates("10.4.7.9", "255.255.0.0");
  assert.equal(hosts.length, 253);
  assert.ok(hosts.every((host) => host.startsWith("10.4.7.")));
});

test("narrow subnets scan only their own range", () => {
  const hosts = lanDiscoveryCandidates("192.168.1.130", "255.255.255.128");
  assert.equal(hosts.length, 125);
  assert.ok(hosts.every((host) => Number(host.split(".")[3]) >= 129 && Number(host.split(".")[3]) <= 254));
});

test("unusable interfaces produce no candidates", () => {
  assert.deepEqual(lanDiscoveryCandidates("192.168.1.8", "255.255.255.254"), []);
  assert.deepEqual(lanDiscoveryCandidates("192.168.1.8", "255.255.255.255"), []);
  assert.deepEqual(lanDiscoveryCandidates("169.254.3.4", "255.255.0.0"), []);
  assert.deepEqual(lanDiscoveryCandidates("", "255.255.255.0"), []);
});
test("remembered addresses are probed first, then neighbours", () => {
  const hosts = lanDiscoveryCandidates("192.168.1.8", "255.255.255.0", {
    preferred: ["192.168.1.77", "192.168.9.9", "192.168.1.8"],
  });
  assert.equal(hosts[0], "192.168.1.77");
  assert.deepEqual(hosts.slice(1, 5), ["192.168.1.7", "192.168.1.9", "192.168.1.6", "192.168.1.10"]);
  assert.equal(hosts.length, 253);
  assert.equal(new Set(hosts).size, hosts.length);
});

test("an excluded address is never re-probed", () => {
  const hosts = lanDiscoveryCandidates("192.168.1.8", "255.255.255.0", {
    preferred: ["192.168.1.77"],
    exclude: ["192.168.1.77"],
  });
  assert.ok(!hosts.includes("192.168.1.77"));
});

test("setup identity matching tolerates both product-number encodings", () => {
  // The HelloAck may report the full model name or just the serial tail.
  assert.ok(matchesSetupIdentity("TS-3003E12345678", "TS-3003E12345678", "12345678"));
  assert.ok(matchesSetupIdentity("12345678", "TS-3003E12345678", "12345678"));
  assert.ok(matchesSetupIdentity("ts3003e12345678", "TS-3003E12345678", "12345678"));
  assert.ok(!matchesSetupIdentity("TS-3003E87654321", "TS-3003E12345678", "12345678"));
  assert.ok(!matchesSetupIdentity(null, "TS-3003E12345678", "12345678"));
  // Unnumbered products can only be matched on the advertised name.
  assert.ok(matchesSetupIdentity("TS-5000X", "TS-5000X", ""));
  assert.ok(!matchesSetupIdentity("TS-5000Y", "TS-5000X", ""));
});

test("trusted identity falls back to the advertised name", () => {
  assert.equal(trustedDeviceId("TS-3003E12345678", "whatever"), "TS-3003E12345678");
  assert.equal(trustedDeviceId(null, "TS-5000X"), "TS-5000X");
  assert.equal(trustedDeviceId("   ", "TS-5000X"), "TS-5000X");
  assert.equal(trustedDeviceId(null, "  "), null);
});

const unnumberedLanDevice: LanDevice = {
  model: "TS-3003E",
  host: "172.20.10.3",
  port: 18080,
  endpoint: "172.20.10.3:18080",
  productNumber: null,
  firmware: "1.0.0",
  profileId: 1,
  protocolVersion: "1.0",
};

const unnumberedTrustedDevice: TrustedWifiDevice = {
  deviceId: "TS-3003E",
  advertisedName: "TS-3003E",
  alias: "训练室",
  endpoint: "172.20.10.3:18080",
  productNumber: null,
  profileId: 1,
  lastConnectedAt: "2026-08-23T00:00:00.000Z",
  pairingPin: "123456",
};

test("an unnumbered LAN device stays visible without inheriting endpoint trust", () => {
  assert.equal(lanDeviceId(unnumberedLanDevice), "172.20.10.3:18080");
  assert.equal(
    trustedRecordForLanDevice(unnumberedLanDevice, [unnumberedTrustedDevice]),
    undefined,
  );
});

test("an unnumbered device never inherits trust from its saved endpoint", () => {
  assert.equal(
    trustedWifiDeviceMatchesLanProbe(unnumberedTrustedDevice, unnumberedLanDevice),
    false,
  );
  assert.equal(
    trustedWifiDeviceMatchesLanProbe(unnumberedTrustedDevice, {
      ...unnumberedLanDevice,
      host: "172.20.10.4",
      endpoint: "172.20.10.4:18080",
    }),
    false,
  );
});

test("an unnumbered trusted device matches its exact saved endpoint", () => {
  assert.equal(
    trustedSavedEndpointMatchesLanProbe(unnumberedTrustedDevice, unnumberedLanDevice),
    true,
  );
});

test("an unnumbered trusted device rejects a different endpoint", () => {
  assert.equal(
    trustedSavedEndpointMatchesLanProbe(unnumberedTrustedDevice, {
      ...unnumberedLanDevice,
      host: "172.20.10.4",
      endpoint: "172.20.10.4:18080",
    }),
    false,
  );
});

test("a saved endpoint still rejects a different numbered device", () => {
  assert.equal(
    trustedSavedEndpointMatchesLanProbe(
      {
        ...unnumberedTrustedDevice,
        deviceId: "TS-3003E00000001",
        advertisedName: "TS-3003E00000001",
        productNumber: "TS-3003E00000001",
      },
      {
        ...unnumberedLanDevice,
        productNumber: "TS-3003E00000002",
      },
    ),
    false,
  );
});

test("the probe pool stops early once a match is found", async () => {
  const attempted: string[] = [];
  const found = await runBoundedProbes(
    ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"],
    async (item) => {
      attempted.push(item);
      return item === "c" ? item : null;
    },
    { initialConcurrency: 2 },
  );

  assert.equal(found, "c");
  assert.ok(attempted.length < 10, `expected an early stop, probed ${attempted.length}`);
});

test("the probe pool halves its concurrency and retries when sockets run out", async () => {
  const observed: number[] = [];
  let inFlight = 0;
  let capacity = 3;
  let refusals = 0;

  const found = await runBoundedProbes(
    Array.from({ length: 24 }, (_, index) => index),
    async (item) => {
      if (inFlight >= capacity) {
        refusals += 1;
        throw new ProbeCapacityError("too many sockets");
      }
      inFlight += 1;
      observed.push(inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight -= 1;
      return item === 23 ? "found" : null;
    },
    { initialConcurrency: 8 },
  );

  // Starting above the real ceiling must not abort the run: refused addresses are
  // retried after the pool backs off, so the answer is still reached.
  assert.equal(found, "found");
  assert.ok(refusals > 0, "the capacity limit should have been hit at least once");
  assert.ok(Math.max(...observed) <= capacity);
  capacity = 3;
});

test("the probe pool resolves to null when nothing answers", async () => {
  assert.equal(await runBoundedProbes([1, 2, 3], async () => null, { initialConcurrency: 2 }), null);
  assert.equal(await runBoundedProbes([], async () => "x"), null);
});

test("the probe pool gives up instead of spinning when no socket can ever be created", async () => {
  let attempts = 0;
  const found = await runBoundedProbes(
    [1, 2, 3],
    async () => {
      attempts += 1;
      throw new ProbeCapacityError("no sockets available");
    },
    { initialConcurrency: 4 },
  );

  assert.equal(found, null);
  // Three addresses, each retried a bounded number of times.
  assert.ok(attempts <= 3 * 5, `expected a bounded retry count, saw ${attempts}`);
});


test("LAN probe decodes HelloAck from the real WeChat TCP message event", async () => {
  const { probeLanDevice } = await import("../miniprogram/services/lan-discovery");
  const { createDeviceFrame, encodeDeviceFrame } = await import("../miniprogram/protocol/device-protocol");
  const { encodeWifiEnvelope } = await import("../miniprogram/protocol/wifi-envelope");
  const { FrameType } = await import("../miniprogram/protocol/cpr-protocol");
  let connected = () => {};
  let receive = (_event: { message: ArrayBuffer }) => {};
  const model = "TS-1002CH";
  const payload = [1, 0, 0, model.length, 0, ...Array.from(model, (ch) => ch.charCodeAt(0))];
  const bytes = encodeWifiEnvelope(encodeDeviceFrame(createDeviceFrame(3, FrameType.HelloAck, 1, payload)));
  const device = await probeLanDevice("192.168.1.20", 18080, { createSocket: () => ({
    onConnect: (fn) => { connected = fn; },
    onMessage: (fn) => { receive = fn; },
    onError: () => {}, onClose: () => {}, close: () => {},
    connect: () => connected(),
    write: () => {
      receive({ message: Uint8Array.from(bytes.slice(0, 8)).buffer });
      receive({ message: Uint8Array.from(bytes.slice(8)).buffer });
    },
  }) });
  assert.equal(device?.model, model);
  assert.equal(device?.profileId, 3);
});

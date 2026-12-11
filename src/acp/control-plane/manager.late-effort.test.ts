import { describe, expect, it, vi } from "vitest";
import { awaitGateBeforeSettlement, createDeferred } from "../../../test/helpers/promise.js";
import { createRuntimeConfigFixture } from "./manager.ownership.test-support.js";
import { AcpRuntimeError, installAcpSessionManagerTestLifecycle } from "./manager.test-helpers.js";

const targetModel = "fixture-model";
const fullEffortMenu = ["low", "medium", "high"];

function createFakeAgent({
  effortKey = "effort",
  initialEfforts,
  onModelSelected,
}: {
  effortKey?: string;
  initialEfforts: string[];
  onModelSelected?: () => void;
}) {
  const fixture = createRuntimeConfigFixture({
    agent: "opencode",
    runtimeOptions: { model: targetModel, thinking: "high" },
  });
  let model = "previous-model";
  let effort = "medium";
  let advertisedEfforts = initialEfforts;
  const promptEfforts: string[] = [];
  const configOptions = () => [
    { id: "model", category: "model", currentValue: model },
    ...(advertisedEfforts.length
      ? [
          {
            id: effortKey,
            category: "thought_level",
            currentValue: effort,
            options: advertisedEfforts.map((value) => ({ value, name: value })),
          },
        ]
      : []),
  ];
  fixture.getCapabilities.mockImplementation(async () => ({
    controls: ["session/set_config_option"],
    configOptionKeys: configOptions().map(({ id }) => id),
  }));
  fixture.getStatus.mockImplementation(async () => ({
    details: { configOptions: configOptions() },
  }));
  fixture.setConfigOption.mockImplementation(async ({ key, value }) => {
    if (key === "model") {
      if (model !== value) {
        model = value;
        onModelSelected?.();
      }
    } else {
      if (key !== effortKey || !advertisedEfforts.includes(value)) {
        throw new AcpRuntimeError(
          "ACP_TURN_FAILED",
          `session/set_config_option -32602 Invalid value for config option ${key}: ${value}`,
        );
      }
      effort = value;
    }
    return { configOptions: configOptions() };
  });
  fixture.runTurn.mockImplementation(async function* () {
    promptEfforts.push(effort);
    yield { type: "done" };
  });
  return {
    ...fixture,
    promptEfforts,
    publishEfforts: (efforts: string[]) => {
      advertisedEfforts = efforts;
    },
  };
}

describe("AcpSessionManager effort advertisement", () => {
  installAcpSessionManagerTestLifecycle();

  it.each([
    { name: "no effort key", initialEfforts: [] },
    { name: "one effort value", initialEfforts: ["medium"] },
  ])("applies high when the model initially advertises $name", async ({ initialEfforts }) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const modelSelected = createDeferred();
      let configOptionUpdate = false;
      const agent = createFakeAgent({
        initialEfforts,
        onModelSelected: () => {
          setTimeout(() => {
            agent.publishEfforts(fullEffortMenu);
            configOptionUpdate = true;
          }, 500);
          modelSelected.resolve();
        },
      });
      const firstTurn = agent.run("after-model-selection");
      await awaitGateBeforeSettlement(
        modelSelected.promise,
        firstTurn,
        "Fake model was not selected",
      );
      await vi.advanceTimersByTimeAsync(500);
      expect(configOptionUpdate).toBe(true);
      await firstTurn;
      await agent.run("after-effort-advertisement");

      expect(
        agent.promptEfforts,
        "Requested effort high was not applied before the first prompt or replayed after the full menu arrived",
      ).toEqual(["high", "high"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["effort", "effortLevel"])(
    "applies high through an already advertised %s key",
    async (effortKey) => {
      const agent = createFakeAgent({ effortKey, initialEfforts: fullEffortMenu });
      await agent.run();

      expect(
        agent.promptEfforts,
        `Requested effort high was not applied through ${effortKey}`,
      ).toEqual(["high"]);
    },
  );
});

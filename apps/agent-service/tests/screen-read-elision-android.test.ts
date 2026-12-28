import { describe, expect, test } from "bun:test";
import type { ContextEvent } from "@earendil-works/pi-coding-agent";
import { createActivity } from "../src/extensions/mobile-use/activity.js";
import type { MobileSession } from "../src/extensions/mobile-use/session.js";
import { elideScreenReads, SCREEN_READ_BLOCK, SCREEN_READ_KEEP } from "../src/screen-read-elision.js";

type AgentMessage = ContextEvent["messages"][number];

function assistantMsg(text = "step"): AgentMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
  } as unknown as AgentMessage;
}

function toolResultMsg(toolName: string, text: string, id = "tc_1"): AgentMessage {
  return {
    role: "toolResult",
    toolCallId: id,
    toolName,
    content: [{ type: "text", text }],
    isError: false,
    timestamp: 0,
  } as unknown as AgentMessage;
}

function textOf(msg: AgentMessage): string {
  const content = (msg as { content?: Array<{ type?: string; text?: string }> }).content;
  return content?.find((p) => p.type === "text")?.text ?? "";
}

function androidScreen(seq: number, opts?: {
  app?: string;
  title?: string;
  elements?: Array<Record<string, unknown>>;
}): string {
  return JSON.stringify({
    seq,
    app: opts?.app ?? "Settings",
    title: opts?.title ?? `Screen ${seq}`,
    elements: opts?.elements ?? [
      { ref: "e0", type: "TextView", text: `Heading ${seq}`, box: [0, 0, 100, 40] },
      { ref: "e1", type: "Button", text: `Action ${seq}`, desc: `Action ${seq}`, box: [0, 50, 100, 100] },
    ],
  });
}

function iosXmlScreen(app: string, title: string, label: string): string {
  return [
    "iOS UI state:",
    JSON.stringify({ phone_state: { app_name: app, title } }),
    "",
    "<accessibility_tree>",
    `[0] Application, {{0, 0}, {390, 844}}, label: '${app}'`,
    `[1]   StaticText, {{16, 80}, {300, 30}}, label: '${label}'`,
    "</accessibility_tree>",
  ].join("\n");
}

describe("elideScreenReads Android JSON support", () => {
  test("keeps newest keep (2) Android JSON screen reads intact and elides older ones into visible-text stubs", () => {
    const messages: AgentMessage[] = [];
    for (let i = 1; i <= 10; i++) {
      messages.push(assistantMsg(`turn ${i}`));
      messages.push(toolResultMsg("phone_snapshot", androidScreen(i), `tc_${i}`));
    }

    const result = elideScreenReads(messages, SCREEN_READ_KEEP, SCREEN_READ_BLOCK);
    expect(result.elided).toBe(8);
    expect(result.charsSaved).toBeGreaterThan(0);

    for (let i = 0; i < 8; i++) {
      const body = textOf(result.messages[i * 2 + 1]!);
      expect(body).toContain(
        `[earlier screen read elided: Settings/Screen ${i + 1}, 2 elements; its refs and boxes are stale, use the latest read. Visible text:]`,
      );
      expect(body).toContain(`Heading ${i + 1} · Action ${i + 1}`);
      expect(body).not.toContain(`"ref":"e0"`);
    }

    expect(textOf(result.messages[17]!)).toBe(androidScreen(9));
    expect(textOf(result.messages[19]!)).toBe(androidScreen(10));
  });

  test("deduplicates normalized text/desc/value, formats app/title, handles empty text and 4000-char cap", () => {
    const rich = JSON.stringify({
      seq: 1,
      app: "  com.android.settings ",
      title: "  Network\n  & internet ",
      elements: [
        { ref: "e0", type: "TextView", text: "  Wi-Fi  ", desc: "Wi-Fi", value: "Wi-Fi" },
        { ref: "e1", type: "Switch", text: "", desc: "Toggle\tWi-Fi", value: "On" },
        { ref: "e2", type: "TextView", text: "On", desc: "   ", value: "Connected" },
      ],
    });
    const emptyText = JSON.stringify({
      seq: 2,
      elements: [
        { ref: "e0", type: "View", box: [0, 0, 10, 10] },
      ],
    });
    const longText = JSON.stringify({
      seq: 3,
      app: "Notes",
      elements: [
        { ref: "e0", type: "TextView", text: `fn() { return "ok"; } ${"x".repeat(4500)}` },
      ],
    });

    const messages: AgentMessage[] = [
      assistantMsg("1"),
      toolResultMsg("device_snapshot", rich, "tc_1"),
      assistantMsg("2"),
      toolResultMsg("phone_tap", `tapped\n${emptyText}`, "tc_2"),
      assistantMsg("3"),
      toolResultMsg("codemode", longText, "tc_3"),
      assistantMsg("4"),
      toolResultMsg("phone_snapshot", androidScreen(4), "tc_4"),
      assistantMsg("5"),
      toolResultMsg("phone_snapshot", androidScreen(5), "tc_5"),
    ];

    const result = elideScreenReads(messages, 2, 1);
    expect(result.elided).toBe(3);

    expect(textOf(result.messages[1]!)).toBe(
      "[earlier screen read elided: com.android.settings/Network & internet, 3 elements; its refs and boxes are stale, use the latest read. Visible text:]\n"
      + "Wi-Fi · Toggle Wi-Fi · On · Connected",
    );
    expect(textOf(result.messages[3]!)).toBe(
      "tapped\n[earlier screen read elided: unknown screen, 1 elements; its refs and boxes are stale, use the latest read]",
    );

    const third = textOf(result.messages[5]!);
    const [head, body] = third.split("]\n");
    expect(head).toBe(
      "[earlier screen read elided: Notes, 1 elements; its refs and boxes are stale, use the latest read. Visible text:",
    );
    expect(body?.length).toBe(4000);
    expect(body?.startsWith('fn() { return "ok"; } ')).toBe(true);
  });

  test("does NOT elide arbitrary codemode JSON lacking seq/ref/box/frame markers", () => {
    const arbitrary = JSON.stringify({
      elements: [{ type: "item", text: "keep" }],
    });
    const badMarkers = JSON.stringify({
      seq: null,
      elements: [{ type: "item", text: "keep-too", ref: "not-a-ref", box: [1, 2, 3] }],
    });
    const emptyNoSeq = JSON.stringify({ elements: [] });

    const messages: AgentMessage[] = [
      assistantMsg("1"),
      toolResultMsg("codemode", arbitrary, "tc_1"),
      assistantMsg("2"),
      toolResultMsg("codemode", badMarkers, "tc_2"),
      assistantMsg("3"),
      toolResultMsg("codemode", emptyNoSeq, "tc_3"),
      assistantMsg("4"),
      toolResultMsg("phone_snapshot", androidScreen(4), "tc_4"),
      assistantMsg("5"),
      toolResultMsg("phone_snapshot", androidScreen(5), "tc_5"),
    ];

    const result = elideScreenReads(messages, 2, 1);
    expect(result.elided).toBe(0);
    expect(textOf(result.messages[1]!)).toBe(arbitrary);
    expect(textOf(result.messages[3]!)).toBe(badMarkers);
    expect(textOf(result.messages[5]!)).toBe(emptyNoSeq);
  });

  test("accepts ref, box, or frame element markers without seq", () => {
    const byRef = JSON.stringify({
      app: "Mail",
      elements: [{ ref: "e0", type: "TextView", text: "Inbox" }],
    });
    const byBox = JSON.stringify({
      app: "Mail",
      elements: [{ type: "TextView", text: "Drafts", box: [0, 0, 100, 40] }],
    });
    const byFrame = JSON.stringify({
      app: "Mail",
      elements: [{ type: "TextView", text: "Sent", frame: [0, 40, 100, 80] }],
    });

    const messages: AgentMessage[] = [
      assistantMsg("1"),
      toolResultMsg("codemode", byRef, "tc_1"),
      assistantMsg("2"),
      toolResultMsg("phone_snapshot", byBox, "tc_2"),
      assistantMsg("3"),
      toolResultMsg("device_snapshot", byFrame, "tc_3"),
      assistantMsg("4"),
      toolResultMsg("phone_snapshot", androidScreen(4), "tc_4"),
      assistantMsg("5"),
      toolResultMsg("phone_snapshot", androidScreen(5), "tc_5"),
    ];

    const result = elideScreenReads(messages, 2, 1);
    expect(result.elided).toBe(3);
    expect(textOf(result.messages[1]!)).toContain("Inbox");
    expect(textOf(result.messages[3]!)).toContain("Drafts");
    expect(textOf(result.messages[5]!)).toContain("Sent");
  });

  test("preserves non-screen tool results untouched", () => {
    const screenLike = androidScreen(1);
    const messages: AgentMessage[] = [
      assistantMsg("1"),
      toolResultMsg("web_search", screenLike, "tc_1"),
      assistantMsg("2"),
      toolResultMsg("codemode_extra", screenLike, "tc_2"),
      assistantMsg("3"),
      toolResultMsg("done", "Task completed", "tc_3"),
      assistantMsg("4"),
      toolResultMsg("phone_snapshot", androidScreen(4), "tc_4"),
      assistantMsg("5"),
      toolResultMsg("phone_snapshot", androidScreen(5), "tc_5"),
    ];

    const result = elideScreenReads(messages, 2, 1);
    expect(result.elided).toBe(0);
    expect(textOf(result.messages[1]!)).toBe(screenLike);
    expect(textOf(result.messages[3]!)).toBe(screenLike);
    expect(textOf(result.messages[5]!)).toBe("Task completed");
  });

  test("elides XML iOS accessibility_tree blocks cleanly alongside Android JSON", () => {
    const ios1 = iosXmlScreen("Settings", "General", "About");
    const android2 = androidScreen(2, { app: "Clock", title: "Alarm" });
    const ios3 = iosXmlScreen("Settings", "Display", "Brightness");
    const android4 = androidScreen(4, { app: "Clock", title: "Timer" });

    const messages: AgentMessage[] = [
      assistantMsg("1"),
      toolResultMsg("phone_snapshot", ios1, "tc_1"),
      assistantMsg("2"),
      toolResultMsg("phone_snapshot", android2, "tc_2"),
      assistantMsg("3"),
      toolResultMsg("phone_snapshot", ios3, "tc_3"),
      assistantMsg("4"),
      toolResultMsg("phone_snapshot", android4, "tc_4"),
    ];

    const result = elideScreenReads(messages, 2, 1);
    expect(result.elided).toBe(2);

    const first = textOf(result.messages[1]!);
    expect(first).toContain("[earlier screen read elided: Settings/General, 2 elements; its [N] indices are stale");
    expect(first).toContain("About");

    const second = textOf(result.messages[3]!);
    expect(second).toContain("[earlier screen read elided: Clock/Alarm, 2 elements; its refs and boxes are stale");
    expect(second).toContain("Heading 2 · Action 2");

    expect(textOf(result.messages[5]!)).toBe(ios3);
    expect(textOf(result.messages[7]!)).toBe(android4);
  });
});

describe("createActivity screen-read elision activation", () => {
  function registerContextHandlers(platform: "android" | "ios", flagValue: string | undefined) {
    const handlers: Array<(event: ContextEvent) => unknown> = [];
    const mobile = {
      config: { session_id: "test-session", platform },
      console: { info() {}, warn() {}, error() {} },
      egressDeep: <T>(v: T): T => v,
      env: (key: string) => (key === "LUSOR_ELIDE_SCREEN_READS" ? flagValue : undefined),
      pi: {
        on(event: string, fn: (e: ContextEvent) => unknown) {
          if (event === "context") handlers.push(fn);
        },
      },
      deviceMutationCalls: new Set<string>(),
    } as unknown as MobileSession;
    createActivity(mobile);
    return handlers;
  }

  test("enables screen-read elision by default on both android and ios", () => {
    expect(registerContextHandlers("android", undefined).length).toBe(3);
    expect(registerContextHandlers("ios", undefined).length).toBe(3);
    expect(registerContextHandlers("android", "1").length).toBe(3);
  });

  test("disables screen-read elision when LUSOR_ELIDE_SCREEN_READS is 0, false, or off", () => {
    for (const disabled of ["0", "false", "FALSE", "off", " OFF "]) {
      expect(registerContextHandlers("android", disabled).length).toBe(2);
      expect(registerContextHandlers("ios", disabled).length).toBe(2);
    }
  });
});

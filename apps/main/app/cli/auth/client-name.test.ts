import { describe, expect, it } from "vitest";
import { appNameOf, tokenNameOf } from "./client-name";

describe("授权页 app 参数", () => {
  it("没有 app：视为 prd 命令行，令牌名与原来一致", () => {
    expect(appNameOf(undefined)).toBeNull();
    expect(appNameOf("  ")).toBeNull();
    expect(tokenNameOf(null, "my-mac", "server")).toBe("CLI on my-mac");
    expect(tokenNameOf(null, undefined, "server")).toBe("CLI on server");
    expect(tokenNameOf(null, "", "")).toBe("CLI on unknown-host");
  });
  it("有 app：去控制字符、合并空白、最多 40 字；令牌名用工具名", () => {
    expect(appNameOf(" G-canvas \n")).toBe("G-canvas");
    expect(appNameOf("PM\u0000 Studio\t\tPro")).toBe("PM Studio Pro");
    expect([...appNameOf("长".repeat(60))!].length).toBe(40);
    expect(tokenNameOf("G-canvas", "dan-mac", "server")).toBe("G-canvas on dan-mac");
    expect(tokenNameOf("G-canvas", undefined, "server")).toBe("G-canvas");
  });
});

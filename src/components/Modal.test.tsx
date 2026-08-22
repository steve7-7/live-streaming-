import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import Modal from "./Modal";

it("renders as an accessible dialog and closes with Escape", async () => {
  const onClose = vi.fn();
  const user = userEvent.setup();
  render(
    <Modal open onClose={onClose} title="Settings">
      <button>First action</button>
    </Modal>
  );

  expect(screen.getByRole("dialog", { name: "Settings" })).toHaveAttribute("aria-modal", "true");
  await user.keyboard("{Escape}");
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("restores focus to the opener when closed", () => {
  const opener = document.createElement("button");
  opener.textContent = "Open settings";
  document.body.append(opener);
  opener.focus();

  const { unmount } = render(
    <Modal open onClose={() => undefined} title="Notifications">
      <button>Mark all read</button>
    </Modal>
  );

  unmount();
  expect(document.activeElement).toBe(opener);
  opener.remove();
});

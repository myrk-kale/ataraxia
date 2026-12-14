type View = { slot: number; title: string; session?: string };
type State = { active: number; views: View[] };
type Args = Record<string, unknown>;

export class RemoteWindows {
  private state: State = { active: 0, views: [{ slot: 0, title: "Ataraxia" }] };
  private listeners = new Set<() => void>();
  private creating = false;

  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private update(active: number, views = this.state.views) {
    this.state = { active, views };
    this.listeners.forEach(listener => listener());
  }

  select(slot: number) {
    if (this.state.views.some(view => view.slot === slot)) this.update(slot);
  }

  close(slot: number) {
    const remaining = this.state.views.filter(view => view.slot !== slot);
    if (!remaining.length) return;
    this.update(this.state.active === slot ? remaining.at(-1)!.slot : this.state.active, remaining);
  }

  describe(slot: number, result: unknown) {
    const snapshot = result as { selected_session_id?: string; sessions?: { id: string; title: string }[] } | null;
    if (!Array.isArray(snapshot?.sessions)) return;
    const chat = snapshot.sessions.find(item => item.id === snapshot.selected_session_id);
    const title = chat?.title || "Ataraxia";
    const current = this.state.views.find(view => view.slot === slot);
    if (!current || (current.session === chat?.id && current.title === title)) return;
    this.update(this.state.active, this.state.views.map(view =>
      view === current ? { slot, session: chat?.id, title } : view,
    ));
  }

  async open(args: Args, create: (args: Args) => Promise<unknown>) {
    const existing = this.state.views.find(view => view.session && view.session === args.sessionId);
    if (existing) {
      this.select(existing.slot);
      return existing.slot;
    }
    if (this.creating) throw new Error("A window is already opening.");
    this.creating = true;
    try {
      let slot = 0;
      while (this.state.views.some(view => view.slot === slot)) slot++;
      await create({ ...args, remoteView: this.state.active, targetView: slot });
      this.update(slot, [...this.state.views, { slot, title: "Ataraxia" }]);
      return slot;
    } finally {
      this.creating = false;
    }
  }
}

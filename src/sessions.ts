import { Agent, getAgentByName, type Connection } from "agents";

// One instance ("main") pushes the session list to every open console, so the sidebar never polls.
export class Sessions extends Agent<Env> {
  private async rows() {
    return (await this.env.DB.prepare("SELECT * FROM tasks ORDER BY updated_at DESC LIMIT 500").all()).results;
  }

  async onConnect(conn: Connection) {
    conn.send(JSON.stringify({ type: "tasks", rows: await this.rows() }));
  }

  async changed() {
    if ([...this.getConnections()].length === 0) return;
    this.broadcast(JSON.stringify({ type: "tasks", rows: await this.rows() }));
  }
}

// A failed push must not fail the change itself; the next change or reconnect sends the full list again.
export async function sessionsChanged(env: Env) {
  try {
    await (await getAgentByName(env.Sessions, "main")).changed();
  } catch (err) {
    console.error("sessions push failed", err);
  }
}

function run(argv) {
  let app
  try { app = Application('com.googlecode.iterm2') }
  catch (err) { app = Application('/Applications/iTerm.app') }
  const windows = app.windows()
  for (const window of windows) {
    for (const tab of window.tabs()) {
      for (const pane of tab.sessions()) {
        if (pane.id().toLowerCase() !== argv[0].toLowerCase()) continue
        const sidebar = pane.splitVerticallyWithSameProfile({ command: argv[1] })
        try { sidebar.columns = 58 } catch (err) {}
        pane.select()
        return
      }
    }
  }
  throw new Error('Cannot find the originating iTerm2 pane.')
}

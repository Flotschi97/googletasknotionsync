/**
 * KONFIGURATION
 */
const NOTION_TOKEN = "xxxxxx"; 
const DATABASE_ID = "xxxxx"; 
const TASK_LIST_NAME = "Name vom Google Task Liste"; 

// Notion Spalten-Namen (muss auf die passenden Spaltennamen geändert werden)
const PROP_NAME = "ToDo";             
const PROP_DATE = "Datum";            
const PROP_ID = "Google Task ID";     
const PROP_STATUS = "Done";         

/**
 * HAUPTFUNKTION: 2-Wege-Sync
 */
function syncBothWays() {
  const taskListId = getTaskListId(TASK_LIST_NAME);
  if (!taskListId) return;

  // 1. Alle Daten holen
  const googleTasks = Tasks.Tasks.list(taskListId, { showCompleted: true, showHidden: true }).items || [];
  const notionPages = getAllNotionPages();

  // Map für schnellen Zugriff: Google Task ID -> Google Task Objekt
  let gTaskMap = {};
  googleTasks.forEach(t => gTaskMap[t.id] = t);

  // Map für schnellen Zugriff: Google Task ID -> Notion Page Objekt
  let nPageMap = {};
  let newNotionPages = []; // Seiten ohne Google ID (neu in Notion)

  notionPages.forEach(p => {
    const gId = getNotionProp(p, PROP_ID);
    if (gId) {
      nPageMap[gId] = p;
    } else {
      newNotionPages.push(p);
    }
  });

  // ---------------------------------------------------------
  // SCHRITT A: Google -> Notion (und Updates prüfen)
  // ---------------------------------------------------------
  googleTasks.forEach(gTask => {
    const nPage = nPageMap[gTask.id];

    if (!nPage) {
      // Fall 1: Neu in Google -> Erstelle in Notion
      createNotionPage(gTask);
      Logger.log("Neu in Notion erstellt: " + gTask.title);
    } else {
      // Fall 2: Existiert beides -> Prüfe wer neuer ist
      syncExistingTask(gTask, nPage, taskListId);
    }
  });

  // ---------------------------------------------------------
  // SCHRITT B: Notion -> Google (Nur ganz neue Aufgaben)
  // ---------------------------------------------------------
  newNotionPages.forEach(nPage => {
    // Neu in Notion -> Erstelle in Google
    createGoogleTask(nPage, taskListId);
  });
}

/**
 * ENTSCHEIDUNGSLOGIK: Wer überschreibt wen?
 */
function syncExistingTask(gTask, nPage, taskListId) {
  const gUpdated = new Date(gTask.updated).getTime();
  const nUpdated = new Date(nPage.last_edited_time).getTime();
  
  // Puffer von 60 Sekunden, um Endlos-Loops zu vermeiden
  if (Math.abs(gUpdated - nUpdated) < 60000) return; 

  const nTitle = getNotionProp(nPage, PROP_NAME);
  const nChecked = getNotionCheckbox(nPage, PROP_STATUS);
  const gChecked = (gTask.status === 'completed');

  if (nUpdated > gUpdated) {
    // NOTION ist neuer -> Update Google
    let needsUpdate = false;
    let patch = {};

    if (nTitle !== gTask.title) {
      patch.title = nTitle;
      needsUpdate = true;
    }
    if (nChecked !== gChecked) {
      patch.status = nChecked ? 'completed' : 'needsAction';
      needsUpdate = true;
    }
    // Datum Sync (Optional, da Formate oft tricky sind)
    
    if (needsUpdate) {
      Tasks.Tasks.patch(patch, taskListId, gTask.id);
      Logger.log("Google aktualisiert (von Notion): " + nTitle);
    }

  } else {
    // GOOGLE ist neuer -> Update Notion
    // Wir prüfen, ob sich wirklich was geändert hat, um API Calls zu sparen
    if (nTitle !== gTask.title || nChecked !== gChecked) {
      updateNotionPage(nPage.id, gTask);
      Logger.log("Notion aktualisiert (von Google): " + gTask.title);
    }
  }
}

/**
 * HILFSFUNKTION: Erstellt Task in Google und speichert ID in Notion
 */
function createGoogleTask(nPage, taskListId) {
  const title = getNotionProp(nPage, PROP_NAME) || "Ohne Titel";
  
  const newTask = {
    title: title,
    status: getNotionCheckbox(nPage, PROP_STATUS) ? 'completed' : 'needsAction'
  };

  try {
    const createdTask = Tasks.Tasks.insert(newTask, taskListId);
    // WICHTIG: Die neue ID sofort in Notion speichern!
    saveGoogleIdToNotion(nPage.id, createdTask.id);
    Logger.log("Nach Google exportiert: " + title);
  } catch (e) {
    Logger.log("Fehler beim Erstellen in Google: " + e);
  }
}

// ------------------------------------------------------------------
// BASIS NOTION & GOOGLE FUNKTIONEN (API Calls)
// ------------------------------------------------------------------

function getTaskListId(name) {
  const lists = Tasks.Tasklists.list().items;
  if (!lists) return null;
  const list = lists.find(l => l.title === name);
  return list ? list.id : null;
}

function getAllNotionPages() {
  let pages = [];
  let cursor = undefined;
  do {
    const payload = { page_size: 100 };
    if (cursor) payload.start_cursor = cursor;
    
    const res = UrlFetchApp.fetch(`https://api.notion.com/v1/databases/${DATABASE_ID}/query`, {
      method: 'post',
      headers: {
        "Authorization": "Bearer " + NOTION_TOKEN,
        "Notion-Version": "2022-06-28",
        "Content-Type": "application/json"
      },
      payload: JSON.stringify(payload)
    });
    const data = JSON.parse(res.getContentText());
    pages = pages.concat(data.results);
    cursor = data.next_cursor;
  } while (cursor);
  return pages;
}

function createNotionPage(task) {
  const props = {};
  props[PROP_NAME] = { title: [{ text: { content: task.title } }] };
  props[PROP_ID] = { rich_text: [{ text: { content: task.id } }] };
  props[PROP_STATUS] = { checkbox: (task.status === 'completed') };
  if (task.due) props[PROP_DATE] = { date: { start: task.due.substring(0, 10) } };

  UrlFetchApp.fetch("https://api.notion.com/v1/pages", {
    method: 'post',
    headers: { "Authorization": "Bearer " + NOTION_TOKEN, "Notion-Version": "2022-06-28", "Content-Type": "application/json" },
    payload: JSON.stringify({ parent: { database_id: DATABASE_ID }, properties: props })
  });
}

function updateNotionPage(pageId, task) {
  const props = {};
  props[PROP_NAME] = { title: [{ text: { content: task.title } }] };
  props[PROP_STATUS] = { checkbox: (task.status === 'completed') };
  if (task.due) props[PROP_DATE] = { date: { start: task.due.substring(0, 10) } };

  UrlFetchApp.fetch(`https://api.notion.com/v1/pages/${pageId}`, {
    method: 'patch',
    headers: { "Authorization": "Bearer " + NOTION_TOKEN, "Notion-Version": "2022-06-28", "Content-Type": "application/json" },
    payload: JSON.stringify({ properties: props })
  });
}

function saveGoogleIdToNotion(pageId, googleId) {
  const props = {};
  props[PROP_ID] = { rich_text: [{ text: { content: googleId } }] };
  
  UrlFetchApp.fetch(`https://api.notion.com/v1/pages/${pageId}`, {
    method: 'patch',
    headers: { "Authorization": "Bearer " + NOTION_TOKEN, "Notion-Version": "2022-06-28", "Content-Type": "application/json" },
    payload: JSON.stringify({ properties: props })
  });
}

// Hilfsfunktionen zum Lesen von Notion Properties (Sicherer Zugriff)
function getNotionProp(page, name) {
  if (!page.properties[name]) return null;
  const type = page.properties[name].type;
  if (type === 'title' && page.properties[name].title.length > 0) return page.properties[name].title[0].plain_text;
  if (type === 'rich_text' && page.properties[name].rich_text.length > 0) return page.properties[name].rich_text[0].plain_text;
  return null;
}

function getNotionCheckbox(page, name) {
  if (!page.properties[name]) return false;
  return page.properties[name].checkbox;
}

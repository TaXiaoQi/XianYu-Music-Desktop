// 歌手与专辑目录：聚合条目构造与按目录取曲目路径。

use tauri::State;

use crate::database::{DbState};
use crate::error::CommandError;
use crate::music::types::{AlbumCatalogItem, ArtistCatalogItem};
use crate::music::utils::clamp_i64_to_u32;

use super::common::{db_err, prepare, run_with_db, string_column};

// 歌手目录行 → ArtistCatalogItem。
fn artist_catalog_entry(row: &rusqlite::Row) -> rusqlite::Result<ArtistCatalogItem> {
  let artist_id: i64 = row.get(0)?;
  let artist_name: String = row.get(1)?;
  let song_total: i64 = row.get(2)?;
  let lead_path: String = row.get(3)?;
  let avatar: Option<String> = row.get(4)?;
  Ok(ArtistCatalogItem {
    id: artist_id,
    name: artist_name,
    count: clamp_i64_to_u32(song_total),
    first_song_path: lead_path,
    avatar_path: avatar,
  })
}

/// 歌手目录：按歌手聚合曲目数与代表作路径。
#[tauri::command]
pub async fn get_library_artist_catalog(
  db_state: State<'_, DbState>,
) -> Result<Vec<ArtistCatalogItem>, CommandError> {
  run_with_db(&db_state, |conn| {
    let mut stmt = prepare(
      conn,
      "SELECT artists.id,
                        artists.name, 
                        COUNT(song_artists.song_id) AS song_count, 
                        COALESCE((
                            SELECT songs.path 
                            FROM song_artists AS nested_song_artists 
                            JOIN songs ON songs.id = nested_song_artists.song_id 
                            WHERE nested_song_artists.artist_id = artists.id 
                            ORDER BY songs.added_at DESC, songs.id ASC 
                            LIMIT 1
                        ), ''),
                        artists.avatar_path 
                 FROM artists 
                 JOIN song_artists ON song_artists.artist_id = artists.id 
                 GROUP BY artists.id, artists.name 
                 ORDER BY artists.name COLLATE NOCASE ASC", 
    )?;

    let mut rows = stmt.query([]).map_err(db_err)?;
    let mut roster = Vec::new();
    let mut skipped_rows: usize = 0;
    while let Some(row) = rows.next().map_err(db_err)? {
      if let Ok(entry) = artist_catalog_entry(row) {
        roster.push(entry);
      } else {
        skipped_rows += 1;
      }
    }
    if skipped_rows > 0 {
      eprintln!(
        "[library] 歌手目录有 {} 行映射失败被跳过",
        skipped_rows
      );
    }
    Ok(roster)
  })
  .await
  .map_err(CommandError::from)
}

// 专辑目录行 → AlbumCatalogItem；无 album_key 时用「album::artist」小写合成键。
fn album_catalog_entry(row: &rusqlite::Row) -> rusqlite::Result<AlbumCatalogItem> {
  let raw_key: String = row.get(0)?;
  let album_name: String = row.get(1)?;
  let album_owner: String = row.get(2)?;
  let song_total: i64 = row.get(3)?;
  let lead_path: String = row.get(4)?;

  let identity = match raw_key.trim().is_empty() {
    true => format!(
      "{}::{}",
      album_name.to_ascii_lowercase(),
      album_owner.to_ascii_lowercase()
    ),
    false => raw_key,
  };
  Ok(AlbumCatalogItem {
    key: identity,
    name: album_name,
    count: clamp_i64_to_u32(song_total),
    artist: album_owner,
    first_song_path: lead_path,
  })
}

/// 专辑目录：按专辑三元组聚合曲目数与首曲路径。
#[tauri::command]
pub async fn get_library_album_catalog(
  db_state: State<'_, DbState>,
) -> Result<Vec<AlbumCatalogItem>, CommandError> {
  run_with_db(&db_state, |conn| {
        // 首曲路径改用窗口函数一次算出：分区与排序键与旧相关子查询逐字一致
        // （三元组表达式含 TRIM/COALESCE/NULLIF 全部原样保留），避免每行回表。
        let mut stmt = prepare(
            conn,
            "SELECT
                    COALESCE(NULLIF(TRIM(album_key), ''), '') AS album_key, 
                    COALESCE(NULLIF(TRIM(album), ''), 'Unknown') AS album_name, 
                    COALESCE(NULLIF(TRIM(album_artist), ''), NULLIF(TRIM(artist), ''), 'Unknown') AS album_artist_name, 
                    COUNT(*) AS song_count, 
                    COALESCE(MAX(first_song_path), '') AS first_song_path 
                 FROM (
                    SELECT
                        album_key,
                        album,
                        album_artist,
                        artist,
                        path,
                        ROW_NUMBER() OVER album_order AS album_row_number,
                        CASE WHEN ROW_NUMBER() OVER album_order = 1 THEN COALESCE(path, '') END AS first_song_path
                    FROM songs
                    WHERE COALESCE(scan_excluded, 0) = 0 AND COALESCE(excluded_by_user, 0) = 0
                    WINDOW album_order AS (
                        PARTITION BY 
                            COALESCE(NULLIF(TRIM(album_key), ''), ''), 
                            COALESCE(NULLIF(TRIM(album), ''), 'Unknown'), 
                            COALESCE(NULLIF(TRIM(album_artist), ''), NULLIF(TRIM(artist), ''), 'Unknown')
                        ORDER BY added_at DESC, id ASC
                    )
                 )
                 GROUP BY
                    COALESCE(NULLIF(TRIM(album_key), ''), ''), 
                    COALESCE(NULLIF(TRIM(album), ''), 'Unknown'), 
                    COALESCE(NULLIF(TRIM(album_artist), ''), NULLIF(TRIM(artist), ''), 'Unknown') 
                 ORDER BY album_name COLLATE NOCASE ASC, album_artist_name COLLATE NOCASE ASC", 
        )?;

        let mut rows = stmt.query([]).map_err(db_err)?;
        let mut shelf = Vec::new();
        let mut skipped_rows: usize = 0;
        while let Some(row) = rows.next().map_err(db_err)? {
            if let Ok(entry) = album_catalog_entry(row) {
                shelf.push(entry);
            } else {
                skipped_rows += 1;
            }
        }
        if skipped_rows > 0 {
            eprintln!(
                "[library] 专辑目录有 {} 行映射失败被跳过",
                skipped_rows
            );
        }
        Ok(shelf)
    })
    .await
    .map_err(CommandError::from)
}

/// 某位歌手名下的全部曲目路径（标题排序）。
#[tauri::command]
pub async fn get_library_song_paths_by_artist(
  artist_name: String,
  db_state: State<'_, DbState>,
) -> Result<Vec<String>, CommandError> {
  run_with_db(&db_state, move |conn| {
    let mut stmt = prepare(
      conn,
      "SELECT songs.path
             FROM songs
             JOIN song_artists ON song_artists.song_id = songs.id
             JOIN artists ON artists.id = song_artists.artist_id
             WHERE artists.name = ?1 COLLATE NOCASE
               AND COALESCE(songs.scan_excluded, 0) = 0
               AND COALESCE(songs.excluded_by_user, 0) = 0
             GROUP BY songs.id, songs.path
             ORDER BY COALESCE(NULLIF(TRIM(songs.title), ''), songs.path) COLLATE NOCASE ASC",
    )?;
    string_column(&mut stmt, [artist_name])
  })
  .await
  .map_err(CommandError::from)
}

/// 某张专辑（合成键）名下的全部曲目路径（标题排序）。
#[tauri::command]
pub async fn get_library_song_paths_by_album(
  album_key: String,
  db_state: State<'_, DbState>,
) -> Result<Vec<String>, CommandError> {
  run_with_db(&db_state, move |conn| {
    let mut stmt = prepare(
      conn,
      "SELECT path
             FROM songs
             WHERE LOWER(
                COALESCE(
                  NULLIF(TRIM(album_key), ''),
                  COALESCE(NULLIF(TRIM(album), ''), 'Unknown') || '::' ||
                  COALESCE(NULLIF(TRIM(album_artist), ''), NULLIF(TRIM(artist), ''), 'Unknown')
                )
             ) = LOWER(?1)
               AND COALESCE(scan_excluded, 0) = 0
               AND COALESCE(excluded_by_user, 0) = 0
             ORDER BY COALESCE(NULLIF(TRIM(title), ''), path) COLLATE NOCASE ASC",
    )?;
    string_column(&mut stmt, [album_key])
  })
  .await
  .map_err(CommandError::from)
}

/// 旧版专辑目录 SQL（相关子查询取首曲路径），仅用于等价性回归测试。
#[cfg(test)]
const OLD_ALBUM_CATALOG_SQL: &str = "SELECT
                    COALESCE(NULLIF(TRIM(album_key), ''), '') AS album_key, 
                    COALESCE(NULLIF(TRIM(album), ''), 'Unknown') AS album_name, 
                    COALESCE(NULLIF(TRIM(album_artist), ''), NULLIF(TRIM(artist), ''), 'Unknown') AS album_artist_name, 
                    COUNT(*) AS song_count, 
                    COALESCE((
                        SELECT nested.path 
                        FROM songs AS nested 
                        WHERE (
                            COALESCE(nested.scan_excluded, 0) = 0
                            AND COALESCE(nested.excluded_by_user, 0) = 0
                            AND COALESCE(NULLIF(TRIM(nested.album_key), ''), '') = COALESCE(NULLIF(TRIM(songs.album_key), ''), '') 
                            AND COALESCE(NULLIF(TRIM(nested.album), ''), 'Unknown') = COALESCE(NULLIF(TRIM(songs.album), ''), 'Unknown') 
                            AND COALESCE(NULLIF(TRIM(nested.album_artist), ''), NULLIF(TRIM(nested.artist), ''), 'Unknown') 
                                = COALESCE(NULLIF(TRIM(songs.album_artist), ''), NULLIF(TRIM(songs.artist), ''), 'Unknown') 
                        )
                        ORDER BY nested.added_at DESC, nested.id ASC 
                        LIMIT 1
                    ), '') AS first_song_path 
                 FROM songs
                 WHERE COALESCE(scan_excluded, 0) = 0 AND COALESCE(excluded_by_user, 0) = 0
                 GROUP BY
                    COALESCE(NULLIF(TRIM(album_key), ''), ''), 
                    COALESCE(NULLIF(TRIM(album), ''), 'Unknown'), 
                    COALESCE(NULLIF(TRIM(album_artist), ''), NULLIF(TRIM(artist), ''), 'Unknown') 
                 ORDER BY album_name COLLATE NOCASE ASC, album_artist_name COLLATE NOCASE ASC";

/// 新版专辑目录 SQL（窗口函数取首曲路径），与 get_library_album_catalog 保持逐字一致。
#[cfg(test)]
const NEW_ALBUM_CATALOG_SQL: &str = "SELECT
                    COALESCE(NULLIF(TRIM(album_key), ''), '') AS album_key, 
                    COALESCE(NULLIF(TRIM(album), ''), 'Unknown') AS album_name, 
                    COALESCE(NULLIF(TRIM(album_artist), ''), NULLIF(TRIM(artist), ''), 'Unknown') AS album_artist_name, 
                    COUNT(*) AS song_count, 
                    COALESCE(MAX(first_song_path), '') AS first_song_path 
                 FROM (
                    SELECT
                        album_key,
                        album,
                        album_artist,
                        artist,
                        path,
                        ROW_NUMBER() OVER album_order AS album_row_number,
                        CASE WHEN ROW_NUMBER() OVER album_order = 1 THEN COALESCE(path, '') END AS first_song_path
                    FROM songs
                    WHERE COALESCE(scan_excluded, 0) = 0 AND COALESCE(excluded_by_user, 0) = 0
                    WINDOW album_order AS (
                        PARTITION BY 
                            COALESCE(NULLIF(TRIM(album_key), ''), ''), 
                            COALESCE(NULLIF(TRIM(album), ''), 'Unknown'), 
                            COALESCE(NULLIF(TRIM(album_artist), ''), NULLIF(TRIM(artist), ''), 'Unknown')
                        ORDER BY added_at DESC, id ASC
                    )
                 )
                 GROUP BY
                    COALESCE(NULLIF(TRIM(album_key), ''), ''), 
                    COALESCE(NULLIF(TRIM(album), ''), 'Unknown'), 
                    COALESCE(NULLIF(TRIM(album_artist), ''), NULLIF(TRIM(artist), ''), 'Unknown') 
                 ORDER BY album_name COLLATE NOCASE ASC, album_artist_name COLLATE NOCASE ASC";

#[cfg(test)]
mod tests {
  use super::*;

  // 专辑目录新 SQL 必须与旧相关子查询版本输出完全一致（含行序）。
  #[test]
  fn album_catalog_sql_window_is_equivalent() {
    let conn = rusqlite::Connection::open_in_memory().expect("打开内存库");
    conn
      .execute(
        "CREATE TABLE songs (
            id INTEGER PRIMARY KEY,
            album_key TEXT,
            album TEXT,
            album_artist TEXT,
            artist TEXT,
            path TEXT,
            added_at INTEGER,
            scan_excluded INTEGER NOT NULL DEFAULT 0,
            excluded_by_user INTEGER NOT NULL DEFAULT 0
        )",
        [],
      )
      .expect("建表");
    // 覆盖：NULL/空白键、缺省兜底、added_at 并列、added_at 为 NULL、path 为 NULL。
    let rows: &[(&str, &str, &str, &str, &str, Option<i64>)] = &[
      ("", "Nightfall", "Aurora", "Aurora", "/a/n1.mp3", Some(100)),
      ("  ", "Nightfall", "", "Aurora", "/a/n2.mp3", Some(100)),
      ("", "Nightfall", "", "Aurora", "/a/n3.mp3", Some(50)),
      ("k1", "Echoes", "Bands", "Bands", "/b/e1.mp3", Some(200)),
      ("k1", "Echoes", "", "Bands", "/b/e2.mp3", None),
      ("k2", "", "Bands", "Bands", "/b/x1.mp3", Some(10)),
      ("k2", "  ", "Bands", "Bands", "/b/x2.mp3", Some(10)),
      ("k3", "Split", "", "Singer A", "/c/s1.mp3", Some(5)),
      ("k3", "Split", "Singer A", "Other", "/c/s2.mp3", Some(5)),
      ("k3", "Split", "Singer A", "Other", "/c/s3.mp3", None),
      ("k4", "Untimed", "Z", "Z", "/d/u1.mp3", None),
      ("k4", "Untimed", "Z", "Z", "/d/u2.mp3", Some(7)),
      ("k5", "NullPath", "Q", "Q", "", Some(1)),
      ("k5", "NullPath", "Q", "Q", "/d/np2.mp3", Some(1)),
      ("k6", "Tie", "T", "T", "/d/t2.mp3", Some(9)),
      ("k6", "Tie", "T", "T", "/d/t1.mp3", Some(9)),
      ("k6", "Tie", "T", "T", "/d/t3.mp3", Some(9)),
    ];
    for (key, album, album_artist, artist, path, added_at) in rows {
      conn
        .execute(
          "INSERT INTO songs (album_key, album, album_artist, artist, path, added_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
          rusqlite::params![key, album, album_artist, artist, path, added_at],
        )
        .expect("插入测试行");
    }

    let read_all = |sql: &str| -> Vec<(String, String, String, i64, String)> {
      let mut stmt = conn.prepare(sql).expect("准备语句");
      let mut rows = stmt.query([]).expect("查询");
      let mut out = Vec::new();
      while let Some(row) = rows.next().expect("取行") {
        out.push((
          row.get::<_, String>(0).expect("key"),
          row.get::<_, String>(1).expect("name"),
          row.get::<_, String>(2).expect("artist"),
          row.get::<_, i64>(3).expect("count"),
          row.get::<_, String>(4).expect("path"),
        ));
      }
      out
    };

    let old = read_all(OLD_ALBUM_CATALOG_SQL);
    let new = read_all(NEW_ALBUM_CATALOG_SQL);
    assert_eq!(old, new, "窗口函数版与相关子查询版输出必须逐行一致");
    assert!(!old.is_empty(), "测试数据应产出至少一个分组");
  }
}

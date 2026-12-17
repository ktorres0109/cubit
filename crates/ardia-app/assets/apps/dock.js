ObjC.import("Foundation");
function run([action, path]) {
  const defaults = $.NSUserDefaults.standardUserDefaults;
  const dock = defaults.persistentDomainForName("com.apple.dock");
  if (dock.isNil()) return "";
  const address = $.NSURL.fileURLWithPathIsDirectory(path, true).absoluteString.js;
  const apps = ObjC.deepUnwrap(dock.objectForKey("persistent-apps")) || [];
  const at = (item) => item?.["tile-data"]?.["file-data"]?._CFURLString || "";
  const there = apps.findIndex((item) => at(item) === address);
  const list = dock.objectForKey("persistent-apps").mutableCopy;
  if (action === "add" && there < 0) {
    list.addObject($({
      "tile-type": "file-tile",
      "tile-data": { "file-data": { _CFURLString: address, _CFURLStringType: 15 } },
    }));
  } else if (action === "remove" && there >= 0) {
    list.removeObjectAtIndex(there);
  } else {
    return there >= 0 ? "there" : "";
  }
  const next = dock.mutableCopy;
  next.setObjectForKey(list, "persistent-apps");
  defaults.setPersistentDomainForName(next, "com.apple.dock");
  return "changed";
}

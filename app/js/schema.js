// Field schemas for the three asset types the designer edits, taken from the game's C++
// (Source/Derelict_Empires/Ships/ShipData.h, Data/UETypes.h). The editors, the export's key order and number
// formatting, and the warnings are all driven from here: when the C++ gains a field, add one line here.
//
// Field: { path, label, type, group, def, min, max, step, enum, runtime, syncTo, kinds, help, ref }
//   type     float | int | bool | string | enum | asset | vec3 | rot | tags | hardpoints | sockets
//   group    the editor section it shows in ("hidden": never shown, but kept and exported)
//   runtime  a live value the game changes (current HP...): hidden unless "Show runtime fields" is on
//   syncTo   the max it's kept equal to while runtime fields are hidden
//   kinds    shown only for these Kind values (weapon behaviour, projectile homing)
//   unit     m | m/s | m/s²: the data is in cm (cm/s ...), the editor shows and takes metres
//   ref      for asset fields: what it points at (weapon | projectile | ai | mesh)
(function (root) {
  const ENUMS = {
    HullSize: ["Small_Ship", "Medium_Ship", "Large_Ship", "Huge_Ship"],
    WeaponHardpointType: ["Ballistic_Hardpoint", "Missile_Hardpoint", "Energy_Hardpoint", "Hybrid_Hardpoint", "Composite_Hardpoint"],
    WeaponSize: ["Small_Weapon", "Medium_Weapon", "Large_Weapon", "Huge_Weapon"],
    WeaponType: ["Ballistic", "Missile", "Energy"],
    DamageType: ["High_Explosive", "Kinetic", "Thermal", "Fragmentation", "Emp", "Impact"],
    ShipOrientationAxis: ["PositiveX", "NegativeX", "PositiveY", "NegativeY", "PositiveZ", "NegativeZ"],
    WeaponKind: ["Projectile", "Hitscan", "Beam"],
    ProjectileKind: ["Projectile", "HomingMissile", "DummyMissile"],
  };
  // The game's isWeaponTypeCompatible (Ships/Weapon.cpp).
  const HARDPOINT_ACCEPTS = {
    Ballistic_Hardpoint: ["Ballistic"], Missile_Hardpoint: ["Missile"], Energy_Hardpoint: ["Energy"],
    Hybrid_Hardpoint: ["Ballistic", "Energy"], Composite_Hardpoint: ["Ballistic", "Missile"],
  };

  const S = "Ship_Stats.", P = "Pawn.", RE = "ReverseEngineering.";
  const f = (path, label, type, group, def, extra) => Object.assign({ path, label, type, group, def }, extra || {});

  // ---- DE::ShipClass ----
  const SHIP = [
    // Ship_Stats (DE::ShipStats, Ships/ShipStats.h), in C++ order
    f(S + "HullId", "Hull id", "int", "hidden", 0, { runtime: true }),
    f(S + "Hull_Model", "Hull model", "string", "Identity", ""),
    f(S + "Ship_Name", "Ship name", "string", "Identity", "", { help: "Display name; empty uses the class name" }),
    f(S + "OwnerId", "Owner id", "int", "hidden", -1, { runtime: true }),
    f(S + "HullSize", "Hull size", "enum", "Identity", "Small_Ship", { enum: "HullSize" }),
    f(S + "Hull_HitPointsMin", "Hull HP min", "float", "Durability", 0, { min: 0 }),
    f(S + "Hull_HitPointsMax", "Hull HP", "float", "Durability", 200, { min: 1 }),
    f(S + "Hull_HitPointsCurrent", "Hull HP current", "float", "Durability", 200, { runtime: true, syncTo: S + "Hull_HitPointsMax" }),
    f(S + "Armor_Threshold", "Armor threshold", "float", "Durability", 1, { min: 0, help: "Damage per hit the armor absorbs" }),
    f(S + "Armor_HitPointsMin", "Armor HP min", "float", "Durability", 0, { min: 0 }),
    f(S + "Armor_HitPointsMax", "Armor HP", "float", "Durability", 200, { min: 0 }),
    f(S + "Armor_HitPointsCurrent", "Armor HP current", "float", "Durability", 200, { runtime: true, syncTo: S + "Armor_HitPointsMax" }),
    f(S + "Emp_HitPointsCurrent", "EMP HP current", "float", "Durability", 200, { runtime: true, syncTo: S + "Emp_HitPointsMax" }),
    f(S + "Emp_HitPointsMax", "EMP HP", "float", "Durability", 200, { min: 0 }),
    f(S + "Emp_HitPointsMin", "EMP HP min", "float", "Durability", 0, { min: 0 }),
    f(S + "Emp_HitPointsRegen", "EMP regen /s", "float", "Durability", 12.5, { min: 0 }),
    f(S + "Emp_Knockout", "EMP knockout", "bool", "hidden", false, { runtime: true }),
    f(S + "Shield_Capacitor_Cost_PerDamage", "Shield cost per damage", "float", "Power", 0.05, { min: 0 }),
    f(S + "Shield_Capacitor_Cost_Uptick", "Shield cost uptick", "float", "Power", 0.8, { min: 0 }),
    f(S + "Capacitor_EnergyMin", "Capacitor min", "float", "Power", 1, { min: 0 }),
    f(S + "Capacitor_EnergyMax", "Capacitor", "float", "Power", 100, { min: 0 }),
    f(S + "Capacitor_EnergyCurrent", "Capacitor current", "float", "Power", 100, { runtime: true, syncTo: S + "Capacitor_EnergyMax" }),
    f(S + "Capacitor_RegenPerSecond", "Capacitor regen /s", "float", "Power", 1, { min: 0 }),
    f(S + "Maximum_Crew", "Crew max", "int", "Crew", 100, { min: 0 }),
    f(S + "Minimum_Crew", "Crew min", "int", "Crew", 0, { min: 0 }),
    f(S + "Skeleton_Crew", "Skeleton crew", "int", "Crew", 60, { min: 0 }),
    f(S + "Current_Crew", "Crew current", "int", "Crew", 100, { runtime: true, syncTo: S + "Maximum_Crew" }),
    f(S + "Combat_Effectiveness", "Combat effectiveness", "int", "Crew", 100, { min: 0, max: 100 }),
    f(S + "Sensor_Strength", "Sensor strength", "int", "Sensors", 34000, { min: 0 }),
    f(S + "Hull_Emissions", "Hull emissions", "int", "Sensors", 12000, { min: 0 }),
    f(S + "Ship_Mass", "Mass", "int", "Mobility", 1000, { min: 1 }),
    f(S + "Engine_Thrust_Power", "Engine thrust", "float", "Mobility", 350000, { min: 0 }),
    f(S + "BaseDragCoefficient", "Base drag", "float", "Mobility", 80, { min: 0 }),
    f(S + "DragPerMassUnit", "Drag per mass", "float", "Mobility", 0.15, { min: 0 }),
    f(S + "RotationThrustPercentOfEnginePower", "Rotation thrust %", "float", "Mobility", 10, { min: 0, max: 100 }),
    f(S + "MaxLinearSpeed", "Max speed (m/s)", "float", "Mobility", 30, { min: 0 }),
    f(S + "MaxAngularSpeedDegrees", "Max turn (°/s)", "float", "Mobility", 90, { min: 0 }),
    f(S + "ThrottleRampUpTime", "Throttle ramp up (s)", "float", "Mobility", 2, { min: 0 }),
    f(S + "ThrottleRampDownTime", "Throttle ramp down (s)", "float", "Mobility", 1, { min: 0 }),
    f(S + "Fuel_CapacityMax", "Fuel", "float", "Logistics", 120, { min: 0 }),
    f(S + "Fuel_Capacity_Min", "Fuel min", "float", "Logistics", 0, { min: 0 }),
    f(S + "Fuel_CapacityCurrent", "Fuel current", "float", "Logistics", 120, { runtime: true, syncTo: S + "Fuel_CapacityMax" }),
    f(S + "Fuel_Consumption", "Fuel consumption", "float", "Logistics", 3, { min: 0 }),
    f(S + "Cargo_CapacityMax", "Cargo", "float", "Logistics", 100, { min: 0 }),
    f(S + "Cargo_Capacity_Min", "Cargo min", "float", "Logistics", 0, { min: 0 }),
    f(S + "Cargo_CapacityCurrent", "Cargo current", "float", "Logistics", 0, { runtime: true, max: S + "Cargo_CapacityMax" }),
    f(S + "Material_Upkeep", "Material upkeep", "float", "Logistics", 2.8, { min: 0 }),
    f(S + "Material_UpkeepMin", "Material upkeep min", "float", "Logistics", 0, { min: 0 }),
    f(S + "Is_Mothball", "Mothballed", "bool", "hidden", false, { runtime: true }),
    // ShipClass
    f("WeaponHardpoints", "Weapon hardpoints", "hardpoints", "hardpoints", []),
    // ShipPawnSettings
    f(P + "bShieldRequestedActive", "Shield requested active", "bool", "Advanced", false),
    f(P + "bShieldAlwaysOn", "Shield always on", "bool", "Advanced", false),
    f(P + "bForceFullThrottle", "Force full throttle", "bool", "Advanced", false),
    f(P + "CollisionDamageMultiplier", "Collision damage multiplier", "float", "Advanced", 0.000005, { min: 0 }),
    f(P + "CollisionDamageSpeedExponent", "Collision damage speed exponent", "float", "Advanced", 2, { min: 0 }),
    f(P + "CollisionThrustMassFactor", "Collision thrust mass factor", "float", "Advanced", 0.01, { min: 0 }),
    f(P + "bEnableCapacitorLogging", "Capacitor logging", "bool", "Advanced", false),
    f(P + "CapacitorLogInterval", "Capacitor log interval", "float", "Advanced", 1, { min: 0 }),
    f(P + "EngineSocketName", "Engine socket", "string", "Model", "EngineSocket"),
    f(P + "ShipForwardAxis", "Forward axis", "enum", "Advanced", "PositiveX", { enum: "ShipOrientationAxis" }),
    f(P + "ShipUpAxis", "Up axis", "enum", "Advanced", "PositiveZ", { enum: "ShipOrientationAxis" }),
    f(P + "DefaultMoveAcceptanceRadius", "Move acceptance radius (m)", "float", "Advanced", 150, { unit: "m", min: 0 }),
    f(P + "ArrivalSpeedTolerance", "Arrival speed tolerance (m/s)", "float", "Advanced", 75, { unit: "m/s", min: 0 }),
    f(P + "CollisionRestitution", "Collision restitution", "float", "Advanced", 0.3, { min: 0, max: 1 }),
    f(P + "CollisionAngularImpulseFactor", "Collision angular impulse", "float", "Advanced", 0.03, { min: 0 }),
    f(P + "bUseAutoPilotForMoveTargets", "Autopilot for move targets", "bool", "Advanced", true),
    f(P + "AutoPilotPositionGain", "Autopilot position gain", "float", "Advanced", 0.06, { min: 0 }),
    f(P + "AutoPilotIntegralGain", "Autopilot integral gain", "float", "Advanced", 0.002, { min: 0 }),
    f(P + "AutoPilotVelocityDamping", "Autopilot velocity damping", "float", "Advanced", 0.45, { min: 0 }),
    f(P + "AutoPilotPositionIntegralLimit", "Autopilot integral limit", "float", "Advanced", 6000, { min: 0 }),
    f(P + "AutoPilotFacingResponseAngle", "Autopilot facing angle", "float", "Advanced", 35, { min: 0, max: 180 }),
    f(P + "AutoPilotAngularDamping", "Autopilot angular damping", "float", "Advanced", 0.25, { min: 0 }),
    f(P + "AutoPilotForwardThrustAlignment", "Autopilot thrust alignment", "float", "Advanced", 0.15, { min: 0, max: 1 }),
    f(P + "StrafeThrustFraction", "Strafe thrust fraction", "float", "Advanced", 0.6, { min: 0, max: 1 }),
    f(P + "bAllowAutoPilotReverseThrust", "Autopilot reverse thrust", "bool", "Advanced", true),
    f(P + "AutoPilotReverseDistance", "Autopilot reverse distance (m)", "float", "Advanced", 1200, { unit: "m", min: 0 }),
    f(P + "AutoPilotReverseAlignment", "Autopilot reverse alignment", "float", "Advanced", 0.65, { min: 0, max: 1 }),
    f(P + "AutoPilotSlowDownDistance", "Autopilot slow-down distance (m)", "float", "Advanced", 800, { unit: "m", min: 0 }),
    f("AIClass", "AI class", "asset", "Identity", "", { ref: "ai" }),
    f("Tags", "Tags", "tags", "Identity", []),
    f("Mesh", "Hull mesh", "asset", "Model", "", { ref: "mesh" }),
    f("Sockets", "Sockets", "sockets", "hardpoints", []),
    f("EngineMesh", "Engine mesh", "asset", "Model", "", { ref: "mesh" }),
    f("EngineMeshScale", "Engine mesh scale", "vec3", "Model", { X: 1, Y: 1, Z: 1 }),
    f("MovementCollisionCenter", "Collision box centre (m)", "vec3", "Model", { X: 0, Y: 0, Z: 0 }, { unit: "m" }),
    f("MovementCollisionExtent", "Collision box extent (m)", "vec3", "Model", { X: 50, Y: 50, Z: 50 }, { unit: "m" }),
    f("MeshBoundsOrigin", "Mesh bounds origin (m)", "vec3", "Model", { X: 0, Y: 0, Z: 0 }, { unit: "m" }),
    f("MeshBoundsExtent", "Mesh bounds extent (m)", "vec3", "Model", { X: 50, Y: 50, Z: 50 }, { unit: "m" }),
    f("Operation_Cost", "Operation cost (credits/month)", "int", "Logistics", 0, { min: 0 }),
    f("Troop_Capacity", "Troop capacity (companies)", "int", "Logistics", 0, { min: 0, optional: true, help: "Companies it can carry; 0 carries none" }),
    f(RE + "Difficulty", "Reverse-eng. difficulty", "int", "Advanced", 4, { min: 0, optional: true }),
    f(RE + "Pips", "Reverse-eng. pips", "int", "Advanced", 3, { min: 1, optional: true }),
    f(RE + "MonthsPerPip", "Reverse-eng. months per pip", "int", "Advanced", 4, { min: 1, optional: true }),
    f(RE + "ResearchYield", "Reverse-eng. research yield", "int", "Advanced", 300, { min: 0, optional: true }),
  ];

  // ---- DE::WeaponClass ----
  const W = "WeaponStats.", B = "Weapon.";
  const PROJ = ["Projectile"], TRACE = ["Hitscan", "Beam"], BEAM = ["Beam"];
  const WEAPON = [
    f("Kind", "Kind", "enum", "Weapon", "Projectile", { enum: "WeaponKind" }),
    f(W + "Weapon_Name", "Display name", "string", "Weapon", ""),
    f(W + "Weapon_Type", "Weapon type", "enum", "Weapon", "Ballistic", { enum: "WeaponType" }),
    f(W + "Weapon_Size", "Size", "enum", "Weapon", "Small_Weapon", { enum: "WeaponSize" }),
    f(W + "Primary_Weapon_Damage", "Damage", "float", "Damage", 240, { min: 0 }),
    f(W + "Primary_Damage_Type", "Damage type", "enum", "Damage", "High_Explosive", { enum: "DamageType" }),
    f(W + "Second_Weapon_Damage", "Secondary damage", "float", "Damage", 0, { min: 0, help: "Used only when the primary damage is 0" }),
    f(W + "Damage_Type", "Secondary damage type", "enum", "Damage", "High_Explosive", { enum: "DamageType" }),
    f(W + "Fire_Rate", "Fire rate (shots/min)", "float", "Damage", 1, { min: 0, help: "The game fires every 60 / rate seconds" }),
    f(W + "Weapon_Range", "Range (m)", "float", "Damage", 1200, { unit: "m", min: 0 }),
    f(W + "Capacitor_Cost", "Capacitor cost / shot", "float", "Ammo & power", 1, { min: 0 }),
    f(W + "Ammo_Charge_Cost", "Ammo per shot", "float", "Ammo & power", 1, { min: 0 }),
    f(W + "Current_Ammo_Charges", "Ammo current", "float", "Ammo & power", 10, { runtime: true, syncTo: W + "Max_Ammo_Charges" }),
    f(W + "Ammo_DoesRegen", "Ammo regenerates", "bool", "Ammo & power", true),
    f(W + "Ammo_Charge_Reload_Timer", "Reload time (s)", "float", "Ammo & power", 6, { min: 0 }),
    f(W + "Min_Ammo_Charges", "Ammo min", "float", "Ammo & power", 0, { min: 0 }),
    f(W + "Max_Ammo_Charges", "Ammo max", "float", "Ammo & power", 10, { min: 0 }),
    f(B + "AimRotationInterpSpeed", "Aim speed", "float", "Behaviour", 6, { min: 0 }),
    f(B + "FireControlRangePercent", "Fire-control range bonus", "float", "Behaviour", 0.05, { min: 0 }),
    f(B + "bDrawDebugTrace", "Draw debug trace", "bool", "Debug", false),
    f(B + "bEnableWeaponLogging", "Weapon logging", "bool", "Debug", false),
    f(B + "WeaponLogInterval", "Log interval", "float", "Debug", 1, { min: 0 }),
    f(B + "ProjectileClass", "Projectile", "asset", "Behaviour", "", { ref: "projectile", kinds: PROJ }),
    f(B + "ProjectileSpawnSocketName", "Projectile spawn socket", "string", "Behaviour", "Barrel", { kinds: PROJ }),
    f(B + "bAutoFireAtTarget", "Auto-fire at target", "bool", "Behaviour", true),
    f(B + "TraceEmitterSocketName", "Trace emitter socket", "string", "Behaviour", "Barrel", { kinds: TRACE }),
    f(B + "TraceSpreadDegrees", "Trace spread (°)", "float", "Behaviour", 1.5, { min: 0, kinds: TRACE }),
    f(B + "DebugShotTraceDuration", "Debug trace duration", "float", "Debug", 0.05, { min: 0, kinds: TRACE }),
    f(B + "BeamCapsuleRadius", "Beam radius (m)", "float", "Behaviour", 24, { unit: "m", min: 0, kinds: BEAM }),
    f(B + "BeamCapsuleHalfHeight", "Beam half height (m)", "float", "Behaviour", 32, { unit: "m", min: 0, kinds: BEAM }),
    f(B + "bDisableBeamWhenCapacitorIsEmpty", "Beam stops when capacitor empty", "bool", "Behaviour", true, { kinds: BEAM }),
    f(B + "bBeamEnabled", "Beam enabled", "bool", "Behaviour", false, { kinds: BEAM }),
    f("Mesh", "Turret mesh", "asset", "Model", "", { ref: "mesh" }),
    f("Sockets", "Sockets", "sockets", "Model", [{ Name: "Barrel", Location: { X: 55, Y: 0, Z: 0 }, Rotation: { Pitch: 0, Yaw: 0, Roll: 0 } }]),
    f(RE + "Difficulty", "Reverse-eng. difficulty", "int", "Reverse engineering", 4, { min: 0, optional: true }),
    f(RE + "Pips", "Reverse-eng. pips", "int", "Reverse engineering", 3, { min: 1, optional: true }),
    f(RE + "MonthsPerPip", "Reverse-eng. months per pip", "int", "Reverse engineering", 4, { min: 1, optional: true }),
    f(RE + "ResearchYield", "Reverse-eng. research yield", "int", "Reverse engineering", 300, { min: 0, optional: true }),
  ];

  // ---- DE::ProjectileClass ----
  const R = "Projectile.", HOM = ["HomingMissile"], MIS = ["HomingMissile", "DummyMissile"];
  const PROJECTILE = [
    f("Kind", "Kind", "enum", "Projectile", "Projectile", { enum: "ProjectileKind" }),
    f(R + "ProjectileSpeed", "Speed (m/s)", "float", "Flight", 3000, { unit: "m/s", min: 0 }),
    f(R + "ProjectileMaxSpeed", "Max speed (m/s)", "float", "Flight", 3000, { unit: "m/s", min: 0 }),
    f(R + "ProjectileLifetime", "Lifetime (s)", "float", "Flight", 12, { min: 0 }),
    f(R + "ProjectileTravelRangeMultiplier", "Travel range × weapon range", "float", "Flight", 2, { min: 0 }),
    f(R + "OutOfRangeBounceVelocityRetention", "Out-of-range bounce retention", "float", "Flight", 0.6, { min: 0, max: 1 }),
    f(R + "bDestroyOnImpact", "Destroy on impact", "bool", "Flight", true),
    f(R + "HomingAcceleration", "Homing acceleration (m/s²)", "float", "Homing", 9000, { unit: "m/s²", min: 0, kinds: HOM }),
    f(R + "HomingTurnRateDegreesPerSecond", "Homing turn rate (°/s)", "float", "Homing", 360, { min: 0, kinds: HOM }),
    f(R + "bUseVelocityPrediction", "Velocity prediction", "bool", "Homing", true, { kinds: HOM }),
    f(R + "MaxPredictionTime", "Max prediction time", "float", "Homing", 1.5, { min: 0, kinds: HOM }),
    f(R + "InitialTrajectorySpreadDegrees", "Initial spread (°)", "float", "Homing", 4, { min: 0, kinds: MIS }),
    f(R + "RandomPursuitOffsetDistance", "Pursuit offset (m)", "float", "Homing", 250, { unit: "m", min: 0, kinds: MIS }),
    f(R + "RandomPursuitOffsetDecayRate", "Pursuit offset decay", "float", "Homing", 1.5, { min: 0, kinds: MIS }),
    f(R + "CollisionRadius", "Collision radius (m)", "float", "Flight", 12, { unit: "m", min: 0 }),
    f("Mesh", "Mesh", "asset", "Model", "", { ref: "mesh" }),
    f("MeshScale", "Mesh scale", "vec3", "Model", { X: 1, Y: 1, Z: 1 }),
  ];

  // Nested shapes inside arrays (for number formatting and new rows).
  const MOUNT = [
    f("HardpointName", "Hardpoint name", "string", "", ""),
    f("SocketName", "Socket", "string", "", ""),
    f("HardpointType", "Hardpoint type", "enum", "", "Ballistic_Hardpoint", { enum: "WeaponHardpointType" }),
    f("MaxWeaponSize", "Max weapon size", "enum", "", "Small_Weapon", { enum: "WeaponSize" }),
    f("DefaultWeaponClass", "Default weapon", "asset", "", "", { ref: "weapon" }),
  ];

  const TYPES = {
    ship: { type: "DE::ShipClass", short: "ShipClass", fields: SHIP, dir: "data/Ships", groups: ["Identity", "Durability", "Power", "Crew", "Mobility", "Sensors", "Logistics"] },
    weapon: { type: "DE::WeaponClass", short: "WeaponClass", fields: WEAPON, dir: "data/Ships/Weapons", groups: ["Weapon", "Damage", "Ammo & power", "Behaviour", "Debug", "Reverse engineering"] },
    projectile: { type: "DE::ProjectileClass", short: "ProjectileClass", fields: PROJECTILE, dir: "data/Ships/Projectiles", groups: ["Projectile", "Flight", "Homing", "Model"] },
  };
  const kindOfType = (t) => Object.keys(TYPES).find((k) => TYPES[k].type === t) || null;

  // Which number keys are floats when written (the game's files write floats with a decimal point: 24000.0).
  // Keyed by the last path segment within its parent's path; arrays use "*".
  function numberKinds() {
    const out = {};
    for (const [k, t] of Object.entries(TYPES)) {
      const m = {};
      for (const x of t.fields) {
        if (x.type === "float" || x.type === "int") m[x.path] = x.type;
        else if (x.type === "vec3") for (const c of ["X", "Y", "Z"]) m[x.path + "." + c] = "float";
      }
      for (const c of ["X", "Y", "Z"]) m["Sockets.*.Location." + c] = "float";
      for (const c of ["Pitch", "Yaw", "Roll"]) m["Sockets.*.Rotation." + c] = "float";
      out[k] = m;
    }
    return out;
  }

  const Schema = { ENUMS, HARDPOINT_ACCEPTS, TYPES, MOUNT, kindOfType, NUMBER_KINDS: numberKinds() };
  root.Schema = Schema;
  if (typeof module !== "undefined" && module.exports) module.exports = Schema;
})(typeof window !== "undefined" ? window : globalThis);
